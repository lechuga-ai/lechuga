import { describe, expect, it } from "vitest";
import { sameUrl, urlsIn } from "./reply";

// The allow-list that read_page is held to once a reply has read something
// from the web (reply.ts): addresses the person wrote, spelt one way.

describe("sameUrl", () => {
  it("spells the same address one way", () => {
    expect(sameUrl("HTTPS://Example.com/a/../b?x=1#frag")).toBe("https://example.com/b?x=1");
    expect(sameUrl(" https://example.com ")).toBe("https://example.com/");
  });

  it("keeps the query string, since that is where data would be carried out", () => {
    expect(sameUrl("https://example.com/?d=secret")).not.toBe(sameUrl("https://example.com/"));
  });

  it("returns a non-address as it is, so it matches nothing", () => {
    expect(sameUrl("not a url")).toBe("not a url");
  });
});

describe("urlsIn", () => {
  it("finds every http(s) address in a message", () => {
    expect(urlsIn("see https://a.example/x and http://b.example/y?z=1")).toEqual(["https://a.example/x", "http://b.example/y?z=1"]);
  });

  it("drops the sentence's punctuation from the end of an address", () => {
    expect(urlsIn("read https://a.example/page.")).toEqual(["https://a.example/page"]);
    expect(urlsIn("(https://a.example/page)")).toEqual(["https://a.example/page"]);
  });

  it("finds none in plain text", () => {
    expect(urlsIn("nothing here, example.com without a scheme")).toEqual([]);
  });
});
