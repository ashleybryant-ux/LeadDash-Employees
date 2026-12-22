import { describe, expect, it } from "vitest";
import { listsFromHtml } from "../shared/pasteLists";

describe("Pasting a list into the message box", () => {
  it("keeps the numbers of a numbered list, with the lines around it", () => {
    const html = `<meta charset="utf-8"><p>Hi Angel,</p><p>One payment that covers several clients is entered once:</p><ol><li>Go to Insurance &amp; look at the Payments tab.</li><li><p>Select Add insurance payment.</p></li><li>Type 0 in Payment.</li></ol><p>Caroline</p>`;
    expect(listsFromHtml(html)).toBe("Hi Angel,\n\nOne payment that covers several clients is entered once:\n\n1. Go to Insurance & look at the Payments tab.\n2. Select Add insurance payment.\n3. Type 0 in Payment.\n\nCaroline");
  });
  it("writes bullets as dashes, keeps a list's own start number, and indents a list inside a list", () => {
    expect(listsFromHtml("<ul><li>One</li><li>Two<ol start='4'><li>Four</li><li>Five</li></ol></li></ul>")).toBe("- One\n- Two\n  4. Four\n  5. Five");
  });
  it("leaves anything without a list alone", () => {
    expect(listsFromHtml("<p>Just a sentence.</p>")).toBeNull();
    expect(listsFromHtml("")).toBeNull();
  });
  it("drops styles and scripts that came along with the copy", () => {
    expect(listsFromHtml("<style>ol{color:red}</style><script>alert(1)</script><ol><li>Only this</li></ol>")).toBe("1. Only this");
  });
});
