// AIに見せないファイル（秘密鍵やパスワードを含む可能性がある名前）
import path from 'node:path';
const SECRET = /^(\.env(\.(?!example$|sample$).+)?|.+\.(pem|key|pfx|p12|kdbx|ppk)|id_(rsa|dsa|ecdsa|ed25519)|\.netrc|\.npmrc|\.git-credentials|credentials\.json)$/i;
export const hidden = (name) => SECRET.test(path.posix.basename(name));
// 鍵やパスワードらしい文字。外に保存する前に断る（すべては見つけられないので、最後は本人が確認する）
const KEYS = /-----BEGIN [A-Z ]*PRIVATE KEY-----|\b(?:gh[pousr]_\w{20,}|github_pat_\w{20,}|sk-[\w-]{20,}|AKIA[A-Z0-9]{16}|AIza[\w-]{30,}|xox[abprs]-[\w-]{10,}|ntn_\w{20,})|https:\/\/(?:hooks\.slack\.com\/services|(?:\w+\.)?discord(?:app)?\.com\/api\/webhooks)\/\w/;
const PASS = /(?:password|passwd|パスワード|api[ _-]?key|secret|token|トークン)["'`*]*\s*[:=：]\s*["'`*]*(?=[!-~]*\d)(?=[!-~]*[a-z])[!-~]{8,}/i;
export const leaks = (text) => KEYS.test(text) || PASS.test(text);
