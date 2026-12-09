/* 外部媒体资源策略：默认拒绝，只有服务端显式配置的 HTTPS 域名可用。 */
'use strict';

function text(value, max = 512) {
  return String(value == null ? '' : value).trim().slice(0, max);
}

function allowlist() {
  return [...new Set(text(process.env.KM_MEDIA_ALLOWLIST, 4000).toLowerCase().split(/[\s,]+/)
    .map((item) => item.replace(/^\.+|\.+$/g, '')).filter(Boolean))];
}

function hostAllowed(host, rules = allowlist()) {
  const value = text(host, 253).toLowerCase().replace(/\.$/, '');
  return !!value && rules.some((rule) => value === rule || value.endsWith(`.${rule}`));
}

function externalMediaUrl(raw) {
  const value = text(raw, 2000);
  if (!/^https:\/\//i.test(value)) return '';
  try {
    const parsed = new URL(value);
    if (parsed.username || parsed.password || parsed.hostname.includes('..')) return '';
    if (!hostAllowed(parsed.hostname)) return '';
    return parsed.toString();
  } catch (_) {
    return '';
  }
}

function localMediaPath(raw) {
  const value = text(raw, 512);
  if (!value.startsWith('/') || value.includes('..') || /[\\\u0000-\u001f]/.test(value)) return '';
  return value;
}

module.exports = { allowlist, hostAllowed, externalMediaUrl, localMediaPath };
