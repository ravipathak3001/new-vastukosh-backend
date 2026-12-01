/**
 * What can be told about a client from its request, without third-party
 * services or extra packages: browser / OS / device from the User-Agent, and
 * an approximate location from the hosting platform's geo headers (Vercel,
 * Cloudflare) or, failing that, the browser's own time zone.
 *
 * Used for admin login fingerprints and for anonymous visitor analytics.
 */

export type DeviceType = "desktop" | "mobile" | "tablet" | "bot";

export type ParsedAgent = {
  browser: string;
  os: string;
  device: DeviceType;
  bot: boolean;
};

const BOT_RE =
  /bot|crawl|spider|slurp|bingpreview|facebookexternalhit|embedly|quora link preview|whatsapp|telegrambot|discordbot|preview|headless|lighthouse|pagespeed|ahrefs|semrush|mj12|dotbot|petalbot|yandex|baiduspider|duckduckbot|python-requests|curl\/|wget\/|node-fetch|axios\/|go-http-client|java\//i;

export function parseUserAgent(ua: string | undefined | null): ParsedAgent {
  const s = ua ?? "";
  if (!s || BOT_RE.test(s)) return { browser: "Bot", os: "—", device: "bot", bot: true };

  // Order matters: many browsers also claim "Chrome" / "Safari".
  const browser =
    /Edg(e|A|iOS)?\//.test(s) ? "Edge"
    : /OPR\/|Opera/.test(s) ? "Opera"
    : /SamsungBrowser\//.test(s) ? "Samsung Internet"
    : /UCBrowser\//.test(s) ? "UC Browser"
    : /Firefox\/|FxiOS\//.test(s) ? "Firefox"
    : /Chrome\/|CriOS\//.test(s) ? "Chrome"
    : /Safari\//.test(s) && /Version\//.test(s) ? "Safari"
    : /okhttp|Dalvik|CFNetwork/.test(s) ? "App"
    : "Other";

  const os =
    /Windows NT/.test(s) ? "Windows"
    : /Android/.test(s) ? "Android"
    : /iPhone|iPad|iPod/.test(s) ? "iOS"
    : /Mac OS X|Macintosh/.test(s) ? "macOS"
    : /CrOS/.test(s) ? "ChromeOS"
    : /Linux/.test(s) ? "Linux"
    : "Other";

  const device: DeviceType =
    /iPad|Tablet/.test(s) || (/Android/.test(s) && !/Mobile/.test(s)) ? "tablet"
    : /Mobi|iPhone|iPod|Android/.test(s) ? "mobile"
    : "desktop";

  return { browser, os, device, bot: false };
}

export type GeoInfo = {
  /** ISO 3166-1 alpha-2, e.g. "IN". Empty when unknown. */
  country: string;
  region: string;
  city: string;
  /** Where the location came from — so reports can say how sure it is. */
  source: "edge" | "timezone" | "";
};

type Headers = Record<string, string | string[] | undefined>;
const header = (h: Headers, name: string) => {
  const v = h[name];
  return (Array.isArray(v) ? v[0] : v)?.trim() ?? "";
};
const decode = (v: string) => {
  try {
    return decodeURIComponent(v);
  } catch {
    return v;
  }
};

/**
 * Country/region/city from headers set by the edge in front of the server
 * (Vercel: `x-vercel-ip-*`; Cloudflare: `cf-ipcountry`), or forwarded by the
 * website's own collector as `x-vk-geo-*`. Falls back to the browser time zone.
 */
export function geoFromRequest(headers: Headers, timezone?: string | null): GeoInfo {
  const country = (
    header(headers, "x-vk-geo-country") ||
    header(headers, "x-vercel-ip-country") ||
    header(headers, "cf-ipcountry")
  ).toUpperCase();
  if (country && country !== "XX" && country !== "T1") {
    return {
      country,
      region: decode(header(headers, "x-vk-geo-region") || header(headers, "x-vercel-ip-country-region")),
      city: decode(header(headers, "x-vk-geo-city") || header(headers, "x-vercel-ip-city")),
      source: "edge",
    };
  }
  const fromTz = timezone ? TZ_COUNTRY[timezone] : undefined;
  return fromTz
    ? { country: fromTz, region: "", city: "", source: "timezone" }
    : { country: "", region: "", city: "", source: "" };
}

/** IANA time zone → country, for the zones visitors of an Indian site mostly come from. */
const TZ_COUNTRY: Record<string, string> = {
  "Asia/Kolkata": "IN", "Asia/Calcutta": "IN",
  "Asia/Kathmandu": "NP", "Asia/Katmandu": "NP", "Asia/Dhaka": "BD", "Asia/Colombo": "LK",
  "Asia/Karachi": "PK", "Asia/Thimphu": "BT", "Indian/Maldives": "MV",
  "Asia/Dubai": "AE", "Asia/Muscat": "OM", "Asia/Qatar": "QA", "Asia/Riyadh": "SA",
  "Asia/Kuwait": "KW", "Asia/Bahrain": "BH", "Asia/Singapore": "SG", "Asia/Kuala_Lumpur": "MY",
  "Asia/Bangkok": "TH", "Asia/Jakarta": "ID", "Asia/Hong_Kong": "HK", "Asia/Tokyo": "JP",
  "Asia/Shanghai": "CN", "Asia/Seoul": "KR", "Asia/Manila": "PH",
  "Europe/London": "GB", "Europe/Dublin": "IE", "Europe/Paris": "FR", "Europe/Berlin": "DE",
  "Europe/Amsterdam": "NL", "Europe/Brussels": "BE", "Europe/Zurich": "CH", "Europe/Rome": "IT",
  "Europe/Madrid": "ES", "Europe/Stockholm": "SE", "Europe/Oslo": "NO", "Europe/Copenhagen": "DK",
  "Europe/Vienna": "AT", "Europe/Warsaw": "PL", "Europe/Moscow": "RU",
  "America/New_York": "US", "America/Chicago": "US", "America/Denver": "US", "America/Phoenix": "US",
  "America/Los_Angeles": "US", "America/Anchorage": "US", "Pacific/Honolulu": "US",
  "America/Detroit": "US", "America/Indiana/Indianapolis": "US",
  "America/Toronto": "CA", "America/Vancouver": "CA", "America/Edmonton": "CA", "America/Winnipeg": "CA",
  "America/Halifax": "CA", "America/Mexico_City": "MX", "America/Sao_Paulo": "BR",
  "Australia/Sydney": "AU", "Australia/Melbourne": "AU", "Australia/Brisbane": "AU",
  "Australia/Perth": "AU", "Australia/Adelaide": "AU", "Pacific/Auckland": "NZ",
  "Africa/Johannesburg": "ZA", "Africa/Nairobi": "KE", "Africa/Lagos": "NG", "Indian/Mauritius": "MU",
  "Pacific/Fiji": "FJ", "America/Port_of_Spain": "TT", "America/Guyana": "GY", "America/Paramaribo": "SR",
};

/** First IP in X-Forwarded-For (Express's `req.ip` already honours `trust proxy`). */
export function clientIp(reqIp: string | undefined): string {
  return (reqIp ?? "").replace(/^::ffff:/, "");
}
