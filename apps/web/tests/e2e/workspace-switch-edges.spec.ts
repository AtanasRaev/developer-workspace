import { E2E_USERS } from "./support/env";
import { expect, signUp, test } from "./support/fixtures";
import { seedWorkspacePageTeams } from "./support/test-db";
import { address, endpoint, picker, startTouch } from "./support/workspace-switch";

test.use({ hasTouch: true, launchOptions: { ignoreDefaultArgs: ["--hide-scrollbars"] } });

for (const width of [1280, 390] as const) {
  test(`list padding and the first 12 pixels outside each edge protect links at ${width}px`, async ({
    page,
  }) => {
    test.setTimeout(480_000);
    const user = `shellEdges${width}` as const;
    await signUp(page, E2E_USERS[user]);
    await seedWorkspacePageTeams(user, "Collection", 20);
    const { session, summary, list, visit, check } = await picker(page);
    // Replay the two real pages. Each outside tap closes the switch and needs a fresh open.
    const pages = new Map<string, string>();
    await page.route(endpoint, async (route) => {
      const url = route.request().url();
      if (!pages.has(url)) {
        const response = await route.fetch();
        expect(response.ok()).toBe(true);
        pages.set(url, await response.text());
      }
      await route.fulfill({ contentType: "application/json", body: pages.get(url)! });
    });

    await visit(width);
    // Keep a real navigation link behind all four edges, even inside the narrow popover.
    await page.locator("aside").evaluate((aside) => {
      const link = document.createElement("a");
      link.id = "behind";
      link.href = "/app/invitations";
      link.textContent = "Team invitations";
      Object.assign(link.style, { position: "fixed", inset: "0", zIndex: "1" });
      aside.append(link);
    });
    let requests = 0;
    async function open() {
      await summary.press("Enter");
      requests++;
      await page.waitForFunction(
        () => document.querySelector(".workspace-list button")?.textContent === "More Teams",
      );
    }
    for (const height of [820, 812, 821]) {
      await page.setViewportSize({ width, height });
      for (const bottom of [true, false]) {
        await open();
        const { left, right, top, end, contentRight } = await list.evaluate((el) => {
          const box = el.getBoundingClientRect();
          return {
            left: box.left,
            right: box.right,
            top: box.top,
            end: box.bottom,
            contentRight: box.left + el.clientLeft + el.clientWidth,
          };
        });
        // The last pixel inside the right and bottom borders is one less than the box end.
        // At the clipped end of the list, use side padding beside the partial row.
        const edges = [
          ["bottom", left + (bottom ? 45 : 5), end - 4, 0, 1],
          ["top", left + (bottom ? 5 : 45), top + 4, 0, -1],
          ["left", left + 4, top + 24, -1, 0],
          ["right", contentRight - 4, top + 24, 1, 0],
        ] as const;
        for (const [edge, px, py, dx, dy] of edges) {
          await test.step(`${width} × ${height} scrolled to ${bottom ? "end" : "top"}, ${edge}`, async () => {
            for (let distance = 0; distance <= 12; distance++) {
              const outside = distance > 0;
              const x = !outside || !dx ? px : dx < 0 ? left - distance : right - 1 + distance;
              const y = !outside || !dy ? py : dy < 0 ? top - distance : end - 1 + distance;
              for (const action of ["tap", "hold", "response"]) {
                const label = `${action} at (${x}, ${y})`;
                const behind = await list.evaluate(
                  (el, { x, y, bottom }) => {
                    el.scrollTop = bottom ? el.scrollHeight : 0;
                    const atEnd = el.scrollHeight - el.clientHeight - el.scrollTop < 1;
                    return (
                      atEnd === bottom &&
                      document.elementsFromPoint(x, y).some((node) => node.id === "behind")
                    );
                  },
                  { x, y, bottom },
                );
                expect(behind, label).toBe(true);
                await startTouch(page, session, x, y, outside ? "summary" : "div");
                if (action === "hold") await page.waitForTimeout(170);
                if (action === "response") {
                  await list.locator("button").dispatchEvent("click", { detail: 1 });
                  await page.waitForFunction(() => document.querySelector("#teams-end"));
                  requests++;
                }
                await session.send("Input.dispatchTouchEvent", {
                  type: "touchEnd",
                  touchPoints: [],
                });
                expect(await list.count(), label).toBe(outside ? 0 : 1);
                await check(address, requests);
                if (!outside && action !== "response") continue;
                if (!outside) await summary.press("Escape");
                await page.waitForFunction(() => !document.querySelector(".workspace-list a[id]"));
                await open();
              }
            }
          });
        }
        await summary.press("Escape");
        await page.waitForFunction(() => !document.querySelector(".workspace-list a[id]"));
      }
    }
    await check(address, requests);
    expect(await page.pageErrors()).toEqual([]);
  });
}
