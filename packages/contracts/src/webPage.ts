import * as Schema from "effect/Schema";

/** Must match the `url` bound of `WebPageContextRecord`. */
const WEB_PAGE_URL_MAX_CHARS = 2_048;
export const WEB_PAGE_TITLE_MAX_CHARS = 300;
export const WEB_PAGE_DESCRIPTION_MAX_CHARS = 1_000;

export const WebPageGetInput = Schema.Struct({
  url: Schema.String.check(Schema.isMaxLength(WEB_PAGE_URL_MAX_CHARS)),
});
export type WebPageGetInput = typeof WebPageGetInput.Type;

/** What a public web page says about itself in its `<head>`. */
export const WebPageContext = Schema.Struct({
  url: Schema.String.check(Schema.isMaxLength(WEB_PAGE_URL_MAX_CHARS)),
  title: Schema.String.check(Schema.isMaxLength(WEB_PAGE_TITLE_MAX_CHARS)),
  description: Schema.NullOr(
    Schema.String.check(Schema.isMaxLength(WEB_PAGE_DESCRIPTION_MAX_CHARS)),
  ),
  siteName: Schema.NullOr(Schema.String.check(Schema.isMaxLength(WEB_PAGE_TITLE_MAX_CHARS))),
});
export type WebPageContext = typeof WebPageContext.Type;

export class WebPageError extends Schema.TaggedError<WebPageError>()("WebPageError", {
  /** `not-public`: the host is on this machine or a private network, so the link stays text. */
  reason: Schema.Literals(["not-public", "unreadable"]),
  detail: Schema.String,
}) {
  override get message(): string {
    return this.detail;
  }
}
