import { timingSafeEqualStr } from "../auth";

const PREFIX = "readly:audio:v1";
const encoder = new TextEncoder();

function toHex(buffer: ArrayBuffer): string {
  return [...new Uint8Array(buffer)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

async function importKey(secret: string): Promise<CryptoKey> {
  return crypto.subtle.importKey("raw", encoder.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
}

function canonical(articleId: number, expires: number): string {
  return `${PREFIX}:${articleId}:${expires}`;
}

/** 生成音频代理短时签名(小写十六进制 HMAC-SHA256)。 */
export async function signAudio(secret: string, articleId: number, expires: number): Promise<string> {
  const key = await importKey(secret);
  const sig = await crypto.subtle.sign("HMAC", key, encoder.encode(canonical(articleId, expires)));
  return toHex(sig);
}

/** 校验签名、过期时间与格式;比较使用常量时间实现。 */
export async function verifyAudioSignature(
  secret: string,
  articleId: number,
  expires: number,
  provided: string,
  now: number = Math.floor(Date.now() / 1000)
): Promise<boolean> {
  if (!Number.isSafeInteger(expires) || expires <= now) return false;
  if (!/^[0-9a-f]{64}$/i.test(provided)) return false;
  const expected = await signAudio(secret, articleId, expires);
  return timingSafeEqualStr(expected, provided.toLowerCase());
}

/** 生产用 AUTH_TOKEN;未配置令牌的本地环境回退到固定开发密钥。 */
export function audioSigningSecret(authToken: string | undefined): string {
  return authToken ?? "readly-development-audio-signing-key";
}
