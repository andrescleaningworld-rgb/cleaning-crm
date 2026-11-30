// The Email Blast's Unsubscribe page: /unsubscribe/<token>, from the link at
// the bottom of a promotion email. No login: the signed link is the key
// (lib/blastLink.ts; public in proxy.ts). Plain HTML, one big button.
//
// Opening the link only shows "Unsubscribe from these emails?" and the
// button: nothing is saved until the customer taps it (an email security
// scanner that opens every link does not unsubscribe anyone). Mail apps'
// own "Unsubscribe" (List-Unsubscribe-Post, one tap) posts here too.
// Unsubscribing stops Email Blast promotions only: service notices, welcome
// packets, check-ins and complaint emails still go.
// The test link (id 0, "Send test to me") shows the same pages and saves nothing.
// Customer-facing: never "sub".

import { NextRequest } from "next/server";
import { readUnsubscribeToken } from "@/lib/blastLink";
import { escHtml } from "@/lib/simpleEmail";
import { checkRateLimit } from "@/lib/siteLinkRateLimit";
import { WELCOME_COLORS as C, WELCOME_LOGO_URL } from "@/lib/welcomePacket";
import { unsubscribe, unsubscribeLinkOk } from "@/lib/pg/email-blast";

type RouteContext = { params: Promise<{ token: string }> };

const HEADERS = { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "private, no-store", "X-Robots-Tag": "noindex, nofollow", "Referrer-Policy": "no-referrer" };
const PER_MINUTE = 30;

function page(inner: string, status = 200): Response {
  const html =
    `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8" /><meta name="viewport" content="width=device-width, initial-scale=1" />` +
    `<meta name="color-scheme" content="light only" /><title>Cleaning World</title><style>` +
    `body{margin:0;background:#fff;color:${C.text};font:18px/1.5 Arial,Helvetica,sans-serif}` +
    `main{max-width:520px;margin:0 auto;padding:20px 16px;text-align:center}` +
    `img.logo{width:200px;max-width:70%;height:auto}h1{font-size:28px;margin:18px 0 8px;color:${C.header}}` +
    `.btn{display:block;width:100%;box-sizing:border-box;border:0;border-radius:16px;padding:20px;font-size:24px;font-weight:700;color:#fff;background:${C.bar};cursor:pointer;margin-top:14px}` +
    `p.small{font-size:15px;color:${C.muted}}` +
    `</style></head><body><main><img class="logo" src="${WELCOME_LOGO_URL}" alt="Cleaning World Inc." />${inner}</main></body></html>`;
  return new Response(html, { status, headers: HEADERS });
}

const gone = () =>
  page(`<h1>Oops, this link doesn't work anymore.</h1><p>Give us a call at 201-487-1313 and we'll take care of it.</p>`, 404);
const tooMany = () => page(`<h1>One moment, please.</h1><p>Please try again in a minute.</p>`, 429);

const ask = (test: boolean) =>
  page(
    `<h1>Unsubscribe from these emails?</h1>` +
      `<p>You'll stop getting news and offers from Cleaning World.</p>` +
      `<form method="post"><button class="btn" type="submit" name="a" value="unsubscribe">Yes, unsubscribe</button></form>` +
      `<p class="small">You'll still get emails about your service, like holiday schedules and closures.</p>` +
      (test ? `<p class="small">${escHtml("This is a test. Nothing will be saved.")}</p>` : "")
  );

const done = (test: boolean) =>
  page(
    `<h1>All set.</h1><p>You won't get these emails anymore.</p>` +
      `<p class="small">You'll still get emails about your service. Questions? Call us at 201-487-1313.</p>` +
      (test ? `<p class="small">This is a test. Nothing was saved.</p>` : "")
  );

export async function GET(_request: NextRequest, context: RouteContext) {
  try {
    const id = readUnsubscribeToken((await context.params).token);
    if (id === null) return gone();
    if (!(await checkRateLimit(`unsubscribe:${id}`, PER_MINUTE))) return tooMany();
    if (!(await unsubscribeLinkOk(id))) return gone();
    return ask(id === 0);
  } catch (error) {
    console.error("[unsubscribe GET]", error instanceof Error ? error.message : error);
    return gone();
  }
}

export async function POST(_request: NextRequest, context: RouteContext) {
  try {
    const id = readUnsubscribeToken((await context.params).token);
    if (id === null) return gone();
    if (!(await checkRateLimit(`unsubscribe:${id}`, PER_MINUTE))) return tooMany();
    // The page's button, or a mail app's one-tap Unsubscribe (List-Unsubscribe=One-Click): both mean the same.
    if ((await unsubscribe(id)) === "gone") return gone();
    return done(id === 0);
  } catch (error) {
    console.error("[unsubscribe POST]", error instanceof Error ? error.message : error);
    return page(`<h1>That didn't work.</h1><p>Please try again, or call us at 201-487-1313.</p>`, 500);
  }
}
