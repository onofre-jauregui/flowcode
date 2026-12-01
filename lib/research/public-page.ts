import { createHash } from "node:crypto";
import { lookup } from "node:dns/promises";
import { request } from "node:https";
import ipaddr from "ipaddr.js";
import { load } from "cheerio";

export const sha256 = (value: string) => createHash("sha256").update(value).digest("hex");
export const normalize = (value: string) => value.replace(/\s+/gu, " ").trim();

export class PublisherReadError extends Error {
  constructor(readonly reason: string, readonly status?: number) {
    super(reason);
    this.name = "PublisherReadError";
  }
}

const MAX_BYTES = 800_000;
const MAX_REDIRECTS = 3;

function acceptedUrl(value: string) {
  const url = new URL(value);
  if (url.protocol !== "https:" || url.username || url.password || url.port || !url.hostname.includes(".") || ipaddr.isValid(url.hostname)) {
    throw new Error("Expected a public HTTPS web page.");
  }
  return url;
}

async function download(url: URL, signal: AbortSignal) {
  signal.throwIfAborted();
  const addresses = await lookup(url.hostname, { all: true, family: 4 });
  signal.throwIfAborted();
  const address = addresses[0]?.address;
  if (!address || addresses.some(item => ipaddr.process(item.address).range() !== "unicast")) {
    throw new Error("Address is outside the public web.");
  }
  return new Promise<{ body: string; redirect?: string }>((resolve, reject) => {
    const req = request(url, {
      signal,
      family: 4,
      agent: false,
      lookup: (_hostname, _options, callback) => callback(null, address, 4),
      headers: { "User-Agent": "ProspectReview/1.0", Accept: "text/html, text/plain" },
    }, response => {
      const code = response.statusCode ?? 0;
      if (code >= 300 && code < 400 && response.headers.location) {
        response.resume();
        resolve({ body: "", redirect: response.headers.location });
        return;
      }
      const contentType = response.headers["content-type"];
      if (code !== 200 || typeof contentType !== "string" || !/^(text\/html|text\/plain)\b/i.test(contentType)) {
        response.resume();
        reject(new PublisherReadError("unreadable_response", code));
        return;
      }
      let size = 0;
      const buffers: Buffer[] = [];
      response.on("data", (chunk: Buffer) => {
        size += chunk.length;
        if (size > MAX_BYTES) response.destroy(new PublisherReadError("page_size_limit", code));
        else buffers.push(chunk);
      });
      response.on("error", reject);
      response.on("end", () => resolve({ body: Buffer.concat(buffers).toString("utf8") }));
    });
    req.on("error", reject);
    req.end();
  });
}

export async function publicPage(value: string, budget: AbortSignal): Promise<{
  headline: string; url: string; publisher: string; text: string; sha256: string; retrievedAt: string;
  publishedAt: string | null; links?: { url: string; label: string; context: string }[];
}> {
  const signal = AbortSignal.any([budget, AbortSignal.timeout(12_000)]);
  let url = acceptedUrl(value);
  for (let index = 0; index <= MAX_REDIRECTS; index++) {
    const response = await download(url, signal);
    if (response.redirect) {
      url = acceptedUrl(new URL(response.redirect, url).href);
      continue;
    }
    const $ = load(response.body);
    const title = normalize($('meta[property="og:site_name"]').attr("content") || $("title").first().text()).slice(0, 250);
    const publishedAt = $('meta[property="article:published_time"]').attr("content") ?? null;
    $("script,style,template,noscript,nav,footer,aside").remove();
    $("p,li,h1,h2,h3,section,br,div").append(" ");
    const main = $("main").first();
    const content = main.length ? main : $("body");
    const text = normalize(content.text());
    if (text.length < 80) throw new PublisherReadError("insufficient_text", 200);
    const headline = normalize($("h1").first().text() || $('meta[property="og:title"]').attr("content") || $("title").first().text()).slice(0, 240);
    const links = new Map<string, { url: string; label: string; context: string }>();
    for (const anchor of content.find("a[href]")) {
      const link = $(anchor);
      const label = normalize(link.text()).slice(0, 150);
      if (!label) continue;
      try {
        const target = acceptedUrl(new URL(link.attr("href")!, url).href);
        if (!links.has(target.href)) {
          const context = normalize(link.closest("p,li").text() || label).slice(0, 450);
          links.set(target.href, { url: target.href, label, context });
        }
      } catch {
        continue;
      }
      if (links.size === 40) break;
    }
    return { headline, url: url.href, publisher: title || url.hostname, text: text.slice(0, 13_000), sha256: sha256(text), retrievedAt: new Date().toISOString(), publishedAt, links: [...links.values()] };
  }
  throw new Error("Source exceeded the redirect budget.");
}
