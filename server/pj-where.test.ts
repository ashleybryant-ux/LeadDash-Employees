import { describe, expect, it } from "vitest";
import { belongsToWorkspace, leftBehind } from "../shared/pjWhere";

describe("Project Management when the workspace changes", () => {
  const list = { scope: "list", listId: 7 };
  it("knows which places belong to one workspace", () => {
    for (const w of [{ scope: "list" }, { scope: "folder" }, { scope: "doc", id: 1 }, { scope: "board", id: 1 }, { scope: "form", id: 1 }, { scope: "portfolio", id: 1 }, { scope: "dash", id: 3 }]) expect(belongsToWorkspace(w)).toBe(true);
    for (const w of [{ scope: "home" }, { scope: "everything" }, { scope: "mine" }, { scope: "all" }, { scope: "import" }, { scope: "docs" }, { scope: "dash" }, { scope: "time" }, { scope: "templates" }, { scope: "portfolios" }, { scope: "sidebar" }]) expect(belongsToWorkspace(w)).toBe(false);
  });
  it("sends the page Home when a list from the workspace just left is still open", () => {
    expect(leftBehind(1, 2, list, list, false)).toBe(true);
  });
  it("leaves the page alone on the first load, in the same workspace, and on pages every workspace has", () => {
    expect(leftBehind(0, 2, list, list, false)).toBe(false);
    expect(leftBehind(2, 2, list, list, false)).toBe(false);
    const imp = { scope: "import" };
    expect(leftBehind(1, 2, imp, imp, false)).toBe(false);
  });
  it("keeps a place picked together with the change, and a link that names its workspace", () => {
    expect(leftBehind(1, 2, list, { scope: "list", listId: 9 }, false)).toBe(false);
    expect(leftBehind(1, 2, list, list, true)).toBe(false);
  });
});
