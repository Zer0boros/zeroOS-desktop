// PREVIEW/TEST ONLY. Integrated interaction checks for the new Users & Access views,
// run by capture.mjs against the isolated preview. Every check is recorded in
// feature-checks.json; screenshots document each state.
import { writeFileSync } from "node:fs";
import { join } from "node:path";

export async function feature(d, outDir = process.argv[4]) {
  const checks = [];
  const check = (name, pass, detail = "") => { checks.push({ name, pass: Boolean(pass), detail: String(detail) }); };
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const text = () => d.evaluate("document.body.innerText");
  const has = async (needle) => (await text()).includes(needle);
  const waitText = async (needle, timeout = 8000) => { try { await d.waitFor(`document.body.innerText.includes(${JSON.stringify(needle)})`, timeout); return true; } catch { return false; } };
  const control = (key, value) => d.evaluate(`(() => { const el = document.querySelector('[data-control=${key}]'); Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(el, ${JSON.stringify(value)}); el.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`);
  const toPeople = () => d.evaluate("(() => { document.getElementById('users-access-people')?.scrollIntoView({ block: 'start' }); return true; })()");
  const overflow = () => d.evaluate(`(() => {
    const doc = document.documentElement.scrollWidth - window.innerWidth;
    const wide = [...document.querySelectorAll('main *')].filter((el) => { const r = el.getBoundingClientRect(); return r.width > 0 && (r.right > window.innerWidth + 1); }).length;
    return { doc, wide };
  })()`);
  const openUsers = async (query, theme) => {
    await d.open(query, undefined, theme);
    await d.waitFor("document.getElementById('users-access-people')");
    await sleep(900);
  };
  const pick = async (name) => { await d.evaluate(`(() => { [...document.querySelectorAll('[role=listitem] button')].find((b) => b.textContent.includes(${JSON.stringify(name)}))?.click(); return true; })()`); await sleep(400); };
  const disabled = (label) => d.evaluate(`[...document.querySelectorAll('button')].find((b) => b.textContent.trim() === ${JSON.stringify(label)})?.disabled ?? null`);
  const focusInDialog = () => d.evaluate("Boolean(document.activeElement?.closest('[role=dialog]'))");
  const hitTest = (label) => d.evaluate(`(() => { const b = [...document.querySelectorAll('[role=dialog] button')].find((x) => x.textContent.trim() === ${JSON.stringify(label)}); if (!b) return 'missing'; const r = b.getBoundingClientRect(); const top = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2); return top === b || b.contains(top) ? 'ok' : (top?.outerHTML ?? 'none').slice(0, 80); })()`);

  // 1. Production adapter: everything unavailable, nothing synthetic, controls disabled.
  for (const theme of ["dark", "light"]) {
    await d.viewport(1440, 900, { scheme: theme });
    await d.open("", undefined, theme);
    await d.state("s.getState().setAccess('admin'); s.setState({ nav: 'users' });");
    await sleep(600);
    await toPeople(); await d.freeze(0);
    await d.shot(`feature-production-users-1440-${theme}`);
    if (theme === "dark") {
      check("production: compact unavailable notice", await has("Account management isn't available yet") && await has("zeroOS has no account directory yet"));
      check("production: invite disabled", (await disabled("Invite someone")) === true);
      check("production: no synthetic people or preview tray", !(await has("(synthetic)")) && !(await d.evaluate("Boolean(document.querySelector('[data-preview-tray]'))")));
      check("production: legacy panels gone from top, details kept below", !(await has("Current identity")) && await d.evaluate("(() => { const p = document.getElementById('users-access-people'); const t = [...document.querySelectorAll('summary')].find((x) => x.textContent.includes('Administration boundary')); return Boolean(p && t && (p.compareDocumentPosition(t) & Node.DOCUMENT_POSITION_FOLLOWING)); })()"));
      check("production: sensitive activation shown unavailable", await has("Sensitive activation") && await has("storage protection and recovery not qualified"));
      check("production: search/filter disabled", await d.evaluate("document.querySelector('input[placeholder=\"Find a person…\"]').disabled && document.querySelector('select').disabled"));
    }
  }

  // 2. Synthetic roster/detail at desktop, both themes.
  for (const theme of ["dark", "light"]) {
    await d.viewport(1440, 900, { scheme: theme });
    await openUsers("?surface=users", theme);
    await toPeople(); await d.freeze(0);
    await d.shot(`feature-users-roster-1440-${theme}`);
    await pick("Theo"); await toPeople(); await d.freeze(0);
    await d.shot(`feature-users-pending-1440-${theme}`);
  }
  check("pending: read-back decision card", await has("Confirm the person, not just the invitation"));
  check("pending: not usable yet", await d.evaluate("[...document.querySelectorAll('div')].some((r) => r.innerText === 'Can use zeroOS now\\nNo')"));
  await d.click("tab=Permissions"); await sleep(250);
  check("pending grants shown as pending, not active", await has("Pending activation") && await has("Effective now: nothing"));
  await d.freeze(0); await d.shot("feature-users-permissions-pending-1440-light");

  // 3. Exact-effect dialog: focus trap, Escape, focus return, then confirmed read-back.
  await d.viewport(1440, 900);
  await openUsers("?surface=users", "dark");
  await pick("Theo");
  await d.click("text=Review approval");
  check("dialog: exact effect shown before confirm", await waitText("One-use review") && await has("syn-op-"));
  check("dialog: focus is inside dialog", await focusInDialog());
  for (let i = 0; i < 6; i += 1) await d.key("Tab", "Tab", 9);
  check("dialog: Tab keeps focus inside", await focusInDialog());
  check("dialog: Confirm hit-test not covered", (await hitTest("Confirm")) === "ok", await hitTest("Confirm"));
  await d.freeze(0); await d.shot("feature-dialog-exact-effect-1440-dark");
  await d.key("Escape", "Escape", 27); await sleep(400);
  check("dialog: Escape closes", !(await d.evaluate("Boolean(document.querySelector('[role=dialog]'))")));
  check("dialog: focus returns to trigger", await d.evaluate("document.activeElement?.textContent.trim() === 'Review approval'"));
  check("dialog: cancel left account pending", await has("Needs confirmation"));
  await d.click("text=Review approval"); await waitText("One-use review");
  await d.click("text=Confirm");
  check("commit: waiting state is not success", await waitText("not confirmed yet", 2000));
  check("commit: confirmed only after read-back", await waitText("Confirmed by zeroOS") && await has("Read back:"));
  await d.freeze(0); await d.shot("feature-dialog-confirmed-1440-dark");
  await d.key("Escape", "Escape", 27); await sleep(900);
  check("commit: roster reloaded to Active", await d.evaluate("[...document.querySelectorAll('[role=listitem]')].find((r) => r.innerText.includes('Theo'))?.innerText.includes('Active')"));

  // 4. Failure injection: failed / unknown never show success or change state.
  for (const outcome of ["failed", "unknown", "refused"]) {
    await control("outcome", outcome); await sleep(900);
    await pick("Mira");
    await d.click("text=Block access"); await waitText("One-use review");
    await d.click("text=Confirm");
    const title = { failed: "Not completed", unknown: "Result not confirmed", refused: "Refused — nothing changed" }[outcome];
    check(`commit ${outcome}: shows "${title}"`, await waitText(title) && !(await has("Confirmed by zeroOS")));
    await d.freeze(0); await d.shot(`feature-dialog-${outcome}-1440-dark`);
    await d.key("Escape", "Escape", 27); await sleep(900);
    check(`commit ${outcome}: Mira still Active`, await d.evaluate("[...document.querySelectorAll('[role=listitem]')].find((r) => r.innerText.includes('Mira'))?.innerText.includes('Active')"));
  }
  await control("outcome", "confirmed"); await sleep(700);

  // 5. Review expiry.
  await control("reviewSeconds", "5"); await sleep(900);
  await pick("Mira");
  await d.click("text=Block access"); await waitText("One-use review");
  await sleep(6500);
  check("expiry: expired review refuses confirm", await has("This review expired") && (await d.evaluate("[...document.querySelectorAll('[role=dialog] button')].find((b) => b.textContent.trim() === 'Confirm')?.disabled")) === true);
  await d.freeze(0); await d.shot("feature-dialog-expired-1440-dark");
  await d.key("Escape", "Escape", 27); await control("reviewSeconds", "120"); await sleep(800);

  // 6. Lifecycle vs hold; unknown failed-block targets.
  await control("hold", "unknown-targets"); await sleep(900);
  check("hold unknown: held accounts show the hold badge, never a green Active badge", await d.evaluate("[...document.querySelectorAll('[role=listitem]')].filter((r) => r.innerText.includes('Ada Lind') || r.innerText.includes('Mira')).every((r) => r.innerText.includes('Recovery hold') && !r.querySelector('.text-ready'))"));
  check("hold unknown: notice names unknown targets, no acknowledge-all", await has("affected accounts unknown") && !/acknowledge all/i.test(await text()) && await has("There is no acknowledge-all"));
  await pick("Jonah");
  check("blocked+hold: both badges, hold review does not unblock", await has("Recovery hold") && await has("Reviewing the hold does not unblock it"));
  check("blocked+hold: separate Review hold and Unblock actions", (await disabled("Review hold")) === false && (await disabled("Unblock")) === false);
  await toPeople(); await d.freeze(0); await d.shot("feature-users-hold-unknown-1440-dark");
  await pick("Ada");
  check("terminal: no lifecycle actions, no reconfirm", await has("no reconfirm-to-active action") && (await disabled("Unblock")) === null && (await disabled("Review approval")) === null);
  await control("hold", "proved-targets"); await sleep(900);
  check("hold proved: lists only proved target", await has("recorded for: Jonah Pratt (synthetic)"));
  await control("hold", "none"); await sleep(700);

  // 7. Search/filter and stale-context cleanup.
  await d.click("input[placeholder='Find a person…']");
  await d.type("jon");
  await sleep(200);
  check("search: filters roster by name", await d.evaluate("(() => { const rows = [...document.querySelectorAll('[role=listitem]')]; return rows.length === 1 && rows[0].innerText.includes('Jonah'); })()"),
    await d.evaluate("[...document.querySelectorAll('[role=listitem]')].map((r) => r.innerText.split('\\n')[1]).join(',')"));
  await d.evaluate("(() => { const el = document.querySelector('input[placeholder=\"Find a person…\"]'); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, ''); el.dispatchEvent(new Event('input', { bubbles: true })); return true; })()");
  await d.evaluate("(() => { const el = [...document.querySelectorAll('select')].find((s) => s.closest('#users-access-people, section')); Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(el, 'blocked'); el.dispatchEvent(new Event('change', { bubbles: true })); return true; })()");
  await sleep(200);
  check("filter: Blocked shows only blocked", await d.evaluate("(() => { const rows = [...document.querySelectorAll('[role=listitem]')]; return rows.length > 0 && rows.every((r) => r.innerText.includes('Blocked')); })()"));
  await d.evaluate("(() => { [...document.querySelectorAll('[role=listitem] button')][0]?.click(); return true; })()");
  await sleep(300);
  await control("directory", "unavailable"); await sleep(900);
  check("stale cleanup: unavailable directory clears selected person", !(await has("(synthetic)")) && await has("No person to show"));
  await control("directory", "offline"); await sleep(900);
  check("offline: says zeroOS could not be reached, shows no accounts", await has("zeroOS could not be reached") && !(await has("(synthetic)")));
  await toPeople(); await d.freeze(0); await d.shot("feature-users-offline-1440-dark");

  // 8. Tablet and phone widths, both themes; list/detail journey and overflow.
  for (const [w, h, mobile] of [[768, 1024, false], [390, 844, true]]) {
    for (const theme of ["dark", "light"]) {
      await d.viewport(w, h, { mobile, scheme: theme });
      await openUsers("?surface=users", theme);
      await toPeople(); await d.freeze(0);
      await d.shot(`feature-users-roster-${w}-${theme}`);
      const o1 = await overflow();
      await pick("Maximiliana"); await toPeople(); await d.freeze(0);
      await d.shot(`feature-users-detail-long-name-${w}-${theme}`);
      const o2 = await overflow();
      if (theme === "dark") {
        check(`${w}px: no horizontal overflow (roster, long-name detail)`, o1.doc <= 0 && o2.doc <= 0 && o1.wide === 0 && o2.wide === 0, JSON.stringify([o1, o2]));
        check(`${w}px: list → detail journey has back control`, await has("All people") && !(await d.evaluate("[...document.querySelectorAll('[role=listitem]')].some((r) => r.offsetParent)")));
      }
    }
  }

  // 9. Keyboard: Tab reaches the roster and Enter opens a person.
  await d.viewport(1440, 900);
  await openUsers("?surface=users", "dark");
  await d.evaluate("document.querySelector('input[placeholder=\"Find a person…\"]').focus()");
  await d.key("Tab", "Tab", 9); await d.key("Tab", "Tab", 9);
  const focused = await d.evaluate("document.activeElement?.textContent ?? ''");
  await d.key("Enter", "Enter", 13); await sleep(300);
  check("keyboard: Tab reaches first person, Enter opens detail", focused.includes("Ada Lind") && await has("Overview") && await has("Data boundary"), focused.slice(0, 60));
  const ring = await d.evaluate("getComputedStyle(document.activeElement).outlineStyle");
  check("keyboard: focused row shows focus outline", ring !== "none", ring);

  writeFileSync(join(outDir, "feature-checks.json"), JSON.stringify(checks, null, 2));
  const failed = checks.filter((c) => !c.pass);
  console.log(`feature checks: ${checks.length - failed.length}/${checks.length} pass`);
  for (const f of failed) console.log(`FAIL ${f.name} ${f.detail}`);
  if (failed.length) throw new Error(`${failed.length} feature check(s) failed`);
}
