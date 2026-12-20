// מצב נטפרי (Netfree mode) - אותו שרת, אותו מאגר נתונים, אותן עצמאיות, אבל כשהגולשת מגיעה
// דרך הדומיין השני (d.settings.netfreeHosts / משתנה סביבה NETFREE_HOSTS) האתר מציג *רק* את
// מה שמופיע כאן ב"רשימה הלבנה" (ALLOWED_GET) - שאר האתר (מגזין, זירה, קהילה, סיפורים, הרשמה,
// התחברות וכו') פשוט לא קיים בדומיין הזה (404), גם אם יתווסף אליו קוד חדש בעתיד. כך אפשר
// להמשיך לפתח את האתר הראשי בחופשיות בלי שזה יזלוג לגרסת נטפרי ויגרום לחסימה שלה.
//
// ההכרעה "האם הבקשה הזאת נטפרי" נשמרת ב-AsyncLocalStorage (ולא מועברת כפרמטר) כדי שפונקציות
// עומק כמו cardPhotoHtml / sidebarColumnsHtml / page() בשני הקבצים יוכלו לשאול isNetfree() בלי
// לשנות חתימות של עשרות קריאות קיימות.
const { AsyncLocalStorage } = require("async_hooks");
const db = require("./db");

const als = new AsyncLocalStorage();

function runWith(ctx, fn) { return als.run(ctx, fn); }
function currentPath() { const s = als.getStore(); return (s && s.path) || ""; }
function isNetfree() { const s = als.getStore(); return !!(s && s.netfree); }

function normalizeHost(h) {
  return String(h || "").toLowerCase().trim().replace(/:\d+$/, "").replace(/^www\./, "");
}

function configuredHosts() {
  let d = null;
  try { d = db.load(); } catch (e) { d = null; }
  const fromSettings = d && d.settings && d.settings.netfreeHosts ? String(d.settings.netfreeHosts) : "";
  const fromEnv = process.env.NETFREE_HOSTS || "";
  return `${fromSettings},${fromEnv}`.split(/[\s,;]+/).map(normalizeHost).filter(Boolean);
}

function hostIsNetfree(hostHeader) {
  const h = normalizeHost(hostHeader);
  if (!h) return false;
  return configuredHosts().includes(h);
}

// הרשימה הלבנה. כל נתיב שלא מופיע כאן => 404 בדומיין של נטפרי. החיפוש הוא GET; הרשמה/כניסה/אזור אישי
// נפתחו בנפרד (ACCOUNT_GET / ACCOUNT_POST למטה) וניתנים לכיבוי מההגדרות.
const ALLOWED_GET = [
  /^\/$/,
  /^\/search$/,
  /^\/freelancer\/[^/]+$/,
  /^\/freelancer\/[^/]+\/listing\/[^/]+$/,
  /^\/deals$/,
  /^\/about$/,
  /^\/terms$/,
  /^\/privacy$/,
  /^\/accessibility$/,
  /^\/uploads\/[a-zA-Z0-9._-]+$/,
  /^\/icons\/[^/]+$/,
  /^\/img\/[a-f0-9]{40}\.[a-z]+$/,
  /^\/signature\.svg$/,
  /^\/drivers\.vcf$/,
  /^\/unsubscribe\/[a-f0-9]{32}$/,
  /^\/robots\.txt$/,
  /^\/sitemap\.xml$/,
];

// הרשמה/הצטרפות/כניסה והאזור האישי - נפתחו גם בנטפרי לפי בקשה מפורשת (2026-10-21). אפשר לכבות הכל
// בבת אחת מהגדרות נטפרי בניהול (d.settings.netfreeAccountsEnabled), למקרה שנטפרי תחסום בגללם.
// רק מה שנחוץ לבעלת עסק (הצטרפות, עריכת הפרופיל והתחומים שלה) וללקוחה (הרשמה, כניסה, שם) -
// כל שאר הפעולות באזור האישי (הודעות, סטטוסים, סיפורים, משפיעניות וכו') נשארות חסומות.
const ACCOUNT_GET = [
  /^\/join$/, /^\/signup$/, /^\/login$/, /^\/logout$/, /^\/forgot-password$/, /^\/reset-password$/,
  /^\/verify-email$/, /^\/account$/, /^\/freelancer-dashboard$/,
];
const ACCOUNT_POST = [
  /^\/join$/, /^\/signup$/, /^\/login$/, /^\/forgot-password$/, /^\/reset-password$/,
  /^\/account\/update-name$/, /^\/account\/resend-verification$/,
  /^\/api\/ai-description$/, /^\/mailing\/answer$/,
  /^\/freelancer-dashboard$/, /^\/freelancer-dashboard\/listing\/add$/, /^\/freelancer-dashboard\/listing\/[^/]+$/,
];
function kabbalotEnabled() { return settings().netfreeKabbalotEnabled !== false; }
function accountsEnabled() { return settings().netfreeAccountsEnabled !== false; }

// update168: דרושות + סיפורי השראה (קריאה בלבד) נפתחו גם בנטפרי לפי בקשה מפורשת. אפשר לכבות מהגדרות נטפרי בניהול
// (d.settings.netfreeExtraPagesEnabled) - כבוי כברירת מחדל אם נטפרי תחסום בגללם.
const EXTRA_GET = [/^\/jobs$/, /^\/jobs\/requests$/, /^\/jobs\/[^/]+$/, /^\/stories$/, /^\/stories\/[^/]+$/];
function extraPagesEnabled() { return settings().netfreeExtraPagesEnabled === true; } // ברירת מחדל: כבוי - עד שנטפרי יאשרו

function pathAllowed(method, pathname) {
  if (method === "GET" || method === "HEAD") {
    if (ALLOWED_GET.some((re) => re.test(pathname))) return true;
    if (pathname === "/kabbalot") return kabbalotEnabled();
    if (extraPagesEnabled() && EXTRA_GET.some((re) => re.test(pathname)) && pathname !== "/jobs/new") return true;
    return accountsEnabled() && ACCOUNT_GET.some((re) => re.test(pathname));
  }
  if (method === "POST" && /^\/kabbalot\/(take|add-name|report\/[^/]+)$/.test(pathname)) return kabbalotEnabled();
  if (method === "POST" && (pathname === "/search/ai" || /^\/(unsubscribe|subscribe)\/[a-f0-9]{32}$/.test(pathname))) return true; // החיפוש החכם - לא תלוי בהרשמה
  if (method === "POST") return accountsEnabled() && ACCOUNT_POST.some((re) => re.test(pathname));
  return false;
}

function settings() {
  const d = db.load();
  return d.settings || {};
}
function brandName() { return (settings().netfreeBrandName || "").trim() || "SheCan עסקים"; }
function logosOnly() { return isNetfree() && settings().netfreeLogosOnly !== false; }
function indexable() { return settings().netfreeIndexable !== false; }

// עצמאית מוצגת בנטפרי רק אם היא מאושרת, פעילה, ולא סומנה "לא לנטפרי".
function freelancerVisible(f) {
  return !!f && f.status === "approved" && f.active !== false && !f.netfreeHidden;
}

// ----- Sanitizer: רשת ביטחון אחרונה על ה-HTML שיוצא לנטפרי -----
// כל קישור (<a>) שמוביל לנתיב שלא ברשימה הלבנה הופך לטקסט רגיל (בלי קישור), וכל טופס שלא
// מוביל לחיפוש נמחק. כך גם אם איזה רכיב קיים (למשל תג "הסיפור שלה מככב", כפתור מועדפים,
// קישור לפרסום בקשה) הגיע מקוד שלא התכוונו לגעת בו - הוא לא יוצר קישור/טופס לתוכן אסור.
const SAFE_FORM_ACTIONS = new Set(["/search", "/search/ai"]);
function linkPath(href) {
  if (!href) return "";
  if (/^(https?:)?\/\//i.test(href)) return null; // חיצוני - לא נוגעים
  if (/^(mailto:|tel:|#|javascript:)/i.test(href)) return null;
  if (!href.startsWith("/")) return null;
  return href.split("#")[0].split("?")[0];
}
function sanitizeHtml(html) {
  if (typeof html !== "string") return html;
  let out = html.replace(/<form\b[^>]*>[\s\S]*?<\/form>/gi, (m) => {
    const am = m.match(/^<form\b[^>]*\baction="([^"]*)"/i);
    const action = am ? linkPath(am[1]) : "";
    if (am && action && (SAFE_FORM_ACTIONS.has(action) || pathAllowed("POST", action))) return m;
    return "";
  });
  out = out.replace(/<a\b([^>]*)>([\s\S]*?)<\/a>/gi, (m, attrs, inner) => {
    const hm = attrs.match(/\bhref="([^"]*)"/i);
    if (!hm) return m;
    const p = linkPath(hm[1].replace(/&amp;/g, "&"));
    if (p === null) {
      // קישור חיצוני: wa.me / אינסטגרם / אתר העסק - מותר (פרטי יצירת קשר של העסק עצמו).
      return m;
    }
    if (pathAllowed("GET", p)) return m;
    return `<span>${inner}</span>`;
  });
  return out;
}

module.exports = {
  runWith, currentPath, isNetfree, hostIsNetfree, pathAllowed, normalizeHost, configuredHosts,
  accountsEnabled, kabbalotEnabled, extraPagesEnabled, brandName, logosOnly, indexable, freelancerVisible, sanitizeHtml, ALLOWED_GET,
};
