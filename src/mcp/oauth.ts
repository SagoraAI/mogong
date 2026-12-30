import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { mogongHome } from '../config/settings.js';
import { errorMessage } from '../core/errors.js';

/** MCP server 配置里的 OAuth 选项（`oauth: true` 时全部走自动发现） */
export interface McpOAuthConfig {
  clientId?: string;
  clientSecret?: string;
  scopes?: string[];
  redirectPort?: number;
  authorizationUrl?: string;
  tokenUrl?: string;
  registrationUrl?: string;
}

export interface OAuthToken {
  access_token: string;
  token_type?: string;
  refresh_token?: string;
  expires_in?: number;
  expires_at?: number;
  scope?: string;
  /** 动态注册得到的客户端凭据（随令牌一起持久化，供下次进程刷新令牌） */
  client_id?: string;
  client_secret?: string;
}

export interface OAuthDeps {
  fetchFn?: typeof fetch;
  /** 测试/自定义：给定授权 URL 与 redirect_uri，返回带 code 与 state 的回调 URL */
  authorize?: (authorizationUrl: string, redirectUri: string) => Promise<string> | string;
  openBrowser?: (url: string) => void;
  tokenStoreDir?: string;
  now?: () => number;
}

interface OAuthServerMetadata {
  authorization_endpoint?: string;
  token_endpoint?: string;
  registration_endpoint?: string;
  scopes_supported?: string[];
}

function base64url(buf: Buffer): string {
  return buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

export function generatePkce(): { verifier: string; challenge: string } {
  const verifier = base64url(crypto.randomBytes(32));
  const challenge = base64url(crypto.createHash('sha256').update(verifier).digest());
  return { verifier, challenge };
}

function openBrowser(url: string): void {
  try {
    if (process.platform === 'darwin') {
      spawn('open', [url], { detached: true, stdio: 'ignore' }).unref();
    } else if (process.platform === 'win32') {
      spawn('cmd', ['/c', 'start', '', url], { detached: true, stdio: 'ignore' }).unref();
    } else {
      spawn('xdg-open', [url], { detached: true, stdio: 'ignore' }).unref();
    }
  } catch {
    /* 打不开浏览器时用户可手动复制授权 URL */
  }
}

async function fetchJson(fetchFn: typeof fetch, url: string): Promise<any | null> {
  try {
    const res = await fetchFn(url, { headers: { accept: 'application/json' } });
    if (!res.ok) return null;
    return (await res.json()) as any;
  } catch {
    return null;
  }
}

async function startCallbackServer(
  port: number,
): Promise<{ server: http.Server; redirectUri: string; callback: Promise<string> }> {
  let resolveCb!: (url: string) => void;
  let rejectCb!: (err: Error) => void;
  const callback = new Promise<string>((resolve, reject) => {
    resolveCb = resolve;
    rejectCb = reject;
  });
  const server = http.createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    if (url.pathname !== '/callback') {
      res.writeHead(404);
      res.end('Not found');
      return;
    }
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end('<html><body><p>Mogong MCP authorization complete. You can close this window.</p></body></html>');
    resolveCb(url.toString());
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => resolve());
  });
  const addr = server.address();
  const actualPort = typeof addr === 'object' && addr ? addr.port : port;
  const timer = setTimeout(() => rejectCb(new Error('MCP OAuth：等待浏览器授权回调超时')), 5 * 60 * 1000);
  timer.unref?.();
  callback.finally(() => clearTimeout(timer)).catch(() => {});
  return { server, redirectUri: `http://127.0.0.1:${actualPort}/callback`, callback };
}

/**
 * MCP OAuth 2.1 客户端：
 * 资源元数据发现（RFC 9728）→ 授权服务器元数据（RFC 8414）→ 动态客户端注册（RFC 7591，可选）→
 * PKCE 授权码 + 本地回调 → 令牌持久化（~/.mogong/mcp-auth/）与 refresh_token 刷新。
 */
export class McpOAuth {
  private readonly serverUrl: string;
  private readonly cfg: McpOAuthConfig;
  private readonly deps: OAuthDeps;
  private token?: OAuthToken;
  private refreshHint?: string;
  private loaded = false;
  private metadata?: OAuthServerMetadata;
  private clientId?: string;
  private clientSecret?: string;

  constructor(serverUrl: string, config: McpOAuthConfig = {}, deps: OAuthDeps = {}) {
    this.serverUrl = serverUrl;
    this.cfg = config;
    this.deps = deps;
  }

  private get fetchFn(): typeof fetch {
    return this.deps.fetchFn ?? ((input, init) => globalThis.fetch(input, init));
  }

  private now(): number {
    return (this.deps.now ?? Date.now)();
  }

  private get tokenFile(): string {
    const dir = this.deps.tokenStoreDir ?? path.join(mogongHome(), 'mcp-auth');
    const key = crypto.createHash('sha256').update(this.serverUrl).digest('hex').slice(0, 24);
    return path.join(dir, `${key}.json`);
  }

  private loadToken(): OAuthToken | undefined {
    try {
      const raw = JSON.parse(fs.readFileSync(this.tokenFile, 'utf8')) as OAuthToken;
      if (!raw || typeof raw.access_token !== 'string') return undefined;
      if (!this.cfg.clientId && typeof raw.client_id === 'string') {
        this.clientId = raw.client_id;
        this.clientSecret = typeof raw.client_secret === 'string' ? raw.client_secret : this.cfg.clientSecret;
      }
      if (typeof raw.refresh_token === 'string') this.refreshHint = raw.refresh_token;
      return raw;
    } catch {
      return undefined;
    }
  }

  private saveToken(token: OAuthToken): void {
    try {
      fs.mkdirSync(path.dirname(this.tokenFile), { recursive: true, mode: 0o700 });
      fs.writeFileSync(this.tokenFile, JSON.stringify(token, null, 2), { mode: 0o600 });
    } catch {
      /* 令牌落盘失败不影响本次会话 */
    }
  }

  /** 让缓存的 access token 失效（收到 401 时调用），下次获取会先尝试 refresh */
  invalidate(): void {
    if (this.token?.refresh_token) this.refreshHint = this.token.refresh_token;
    this.loaded = true;
    this.token = undefined;
  }

  async getAuthorizationHeader(forceRefresh = false): Promise<string | undefined> {
    const token = await this.ensureToken(forceRefresh);
    return token ? `Bearer ${token.access_token}` : undefined;
  }

  private isExpiring(token: OAuthToken): boolean {
    if (!token.expires_at) return false;
    return token.expires_at <= this.now() + 30_000;
  }

  private async ensureToken(forceRefresh: boolean): Promise<OAuthToken | undefined> {
    if (!this.loaded) {
      this.token = this.loadToken();
      this.loaded = true;
    }
    if (forceRefresh) {
      const rt = this.token?.refresh_token ?? this.refreshHint;
      this.invalidate();
      if (rt) {
        try {
          return await this.refresh(rt);
        } catch {
          /* 刷新失败回到交互授权 */
        }
      }
    } else if (this.token && !this.isExpiring(this.token)) {
      return this.token;
    } else {
      const rt = this.token?.refresh_token ?? this.refreshHint;
      if (rt) {
        try {
          return await this.refresh(rt);
        } catch {
          /* 刷新失败回到交互授权 */
        }
      }
    }
    return await this.interactiveAuthorize();
  }

  private async discover(): Promise<void> {
    if (this.metadata?.authorization_endpoint && this.metadata?.token_endpoint) return;
    const fetchFn = this.fetchFn;
    const u = new URL(this.serverUrl);
    const trimmedPath = u.pathname.replace(/\/$/, '');
    const resourceCandidates = [
      `${u.origin}/.well-known/oauth-protected-resource${trimmedPath}`,
      `${u.origin}/.well-known/oauth-protected-resource`,
    ];
    let asBase: string | undefined;
    for (const c of resourceCandidates) {
      const meta = await fetchJson(fetchFn, c);
      if (meta && Array.isArray(meta.authorization_servers) && typeof meta.authorization_servers[0] === 'string') {
        asBase = meta.authorization_servers[0];
        break;
      }
    }
    if (!asBase) asBase = u.origin;
    const asUrl = new URL(asBase);
    const asPath = asUrl.pathname.replace(/\/$/, '');
    const metaCandidates = [
      `${asUrl.origin}${asPath}/.well-known/oauth-authorization-server`,
      `${asUrl.origin}/.well-known/oauth-authorization-server`,
      `${asUrl.origin}${asPath}/.well-known/openid-configuration`,
    ];
    let metadata: OAuthServerMetadata | undefined;
    for (const mu of metaCandidates) {
      const m = await fetchJson(fetchFn, mu);
      if (m && typeof m.authorization_endpoint === 'string' && typeof m.token_endpoint === 'string') {
        metadata = m as OAuthServerMetadata;
        break;
      }
    }
    this.metadata = {
      authorization_endpoint: metadata?.authorization_endpoint ?? this.cfg.authorizationUrl,
      token_endpoint: metadata?.token_endpoint ?? this.cfg.tokenUrl,
      registration_endpoint: metadata?.registration_endpoint ?? this.cfg.registrationUrl,
      scopes_supported: metadata?.scopes_supported,
    };
    if (!this.metadata.authorization_endpoint || !this.metadata.token_endpoint) {
      throw new Error('MCP OAuth：无法发现授权服务器元数据（authorization_endpoint / token_endpoint）');
    }
  }

  private async ensureClient(redirectUri: string): Promise<void> {
    if (this.cfg.clientId) {
      this.clientId = this.cfg.clientId;
      this.clientSecret = this.cfg.clientSecret;
      return;
    }
    if (this.clientId) return;
    const reg = this.metadata?.registration_endpoint;
    if (!reg) {
      throw new Error('MCP OAuth：服务器未提供动态客户端注册端点，请在配置中设置 clientId');
    }
    const res = await this.fetchFn(reg, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify({
        client_name: 'mogong',
        redirect_uris: [redirectUri],
        grant_types: ['authorization_code', 'refresh_token'],
        response_types: ['code'],
        token_endpoint_auth_method: this.cfg.clientSecret ? 'client_secret_basic' : 'none',
      }),
    });
    if (!res.ok) {
      let text = '';
      try {
        text = await res.text();
      } catch {
        /* ignore */
      }
      throw new Error(`MCP OAuth 动态客户端注册失败：HTTP ${res.status}${text ? `：${text.slice(0, 200)}` : ''}`);
    }
    const data = (await res.json()) as { client_id?: string; client_secret?: string };
    if (typeof data?.client_id !== 'string') throw new Error('MCP OAuth：客户端注册响应缺少 client_id');
    this.clientId = data.client_id;
    if (typeof data.client_secret === 'string') this.clientSecret = data.client_secret;
  }

  private async tokenRequest(params: Record<string, string>): Promise<OAuthToken> {
    await this.discover();
    const body = new URLSearchParams({ ...params, client_id: this.clientId ?? '' });
    if (this.clientSecret) body.set('client_secret', this.clientSecret);
    const res = await this.fetchFn(this.metadata!.token_endpoint!, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
      body: body.toString(),
    });
    if (!res.ok) {
      let text = '';
      try {
        text = await res.text();
      } catch {
        /* ignore */
      }
      throw new Error(`MCP OAuth 令牌请求失败：HTTP ${res.status}${text ? `：${text.slice(0, 200)}` : ''}`);
    }
    const data = (await res.json()) as OAuthToken;
    if (typeof data?.access_token !== 'string' || !data.access_token) {
      throw new Error('MCP OAuth：令牌响应缺少 access_token');
    }
    const now = this.now();
    const stored: OAuthToken = {
      ...data,
      ...(data.refresh_token ? {} : this.token?.refresh_token ? { refresh_token: this.token.refresh_token } : {}),
      expires_at: typeof data.expires_in === 'number' ? now + data.expires_in * 1000 : undefined,
      client_id: this.clientId,
      ...(this.clientSecret ? { client_secret: this.clientSecret } : {}),
    };
    this.token = stored;
    if (stored.refresh_token) this.refreshHint = stored.refresh_token;
    this.saveToken(stored);
    return stored;
  }

  private async refresh(refreshToken: string): Promise<OAuthToken> {
    this.clientId = this.cfg.clientId ?? this.clientId;
    if (!this.clientId) throw new Error('MCP OAuth：缺少 clientId，无法刷新令牌');
    return await this.tokenRequest({ grant_type: 'refresh_token', refresh_token: refreshToken });
  }

  private async interactiveAuthorize(): Promise<OAuthToken> {
    await this.discover();
    const state = base64url(crypto.randomBytes(16));
    const { verifier, challenge } = generatePkce();
    let redirectUri: string;
    let callbackPromise: Promise<string> | undefined;
    let callbackServer: http.Server | undefined;
    if (this.deps.authorize) {
      const port = this.cfg.redirectPort ?? 53682;
      redirectUri = `http://127.0.0.1:${port}/callback`;
    } else {
      const bound = await startCallbackServer(this.cfg.redirectPort ?? 0);
      callbackServer = bound.server;
      redirectUri = bound.redirectUri;
      callbackPromise = bound.callback;
    }
    try {
      await this.ensureClient(redirectUri);
      const authUrl = new URL(this.metadata!.authorization_endpoint!);
      authUrl.searchParams.set('response_type', 'code');
      authUrl.searchParams.set('client_id', this.clientId!);
      authUrl.searchParams.set('redirect_uri', redirectUri);
      authUrl.searchParams.set('state', state);
      authUrl.searchParams.set('code_challenge', challenge);
      authUrl.searchParams.set('code_challenge_method', 'S256');
      if (this.cfg.scopes && this.cfg.scopes.length > 0) authUrl.searchParams.set('scope', this.cfg.scopes.join(' '));
      let callbackUrl: string;
      if (this.deps.authorize) {
        callbackUrl = await this.deps.authorize(authUrl.toString(), redirectUri);
      } else {
        (this.deps.openBrowser ?? openBrowser)(authUrl.toString());
        callbackUrl = await callbackPromise!;
      }
      const cb = new URL(callbackUrl);
      const err = cb.searchParams.get('error');
      if (err) {
        throw new Error(`MCP OAuth 授权失败：${err}${cb.searchParams.get('error_description') ?? ''}`);
      }
      if (cb.searchParams.get('state') !== state) throw new Error('MCP OAuth：state 校验失败');
      const code = cb.searchParams.get('code');
      if (!code) throw new Error('MCP OAuth：授权回调缺少 code');
      return await this.tokenRequest({
        grant_type: 'authorization_code',
        code,
        redirect_uri: redirectUri,
        code_verifier: verifier,
      });
    } finally {
      callbackServer?.close();
    }
  }
}

/** 兼容包装：构造 McpOAuth 并返回鉴权头（失败时抛带 errorMessage 的错误） */
export async function getOAuthAuthorizationHeader(
  serverUrl: string,
  config: McpOAuthConfig,
  deps?: OAuthDeps,
): Promise<string | undefined> {
  try {
    return await new McpOAuth(serverUrl, config, deps).getAuthorizationHeader();
  } catch (err) {
    throw new Error(errorMessage(err));
  }
}
