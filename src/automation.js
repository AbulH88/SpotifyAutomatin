export async function runWebsiteAction(page, payload) {
  const {
    targetUrl,
    username,
    password,
    selectors = {},
    postLoginWaitMs = 2000,
  } = payload;

  const usernameSelector = selectors.username ?? "#username";
  const passwordSelector = selectors.password ?? "#password";
  const submitSelector = selectors.submit ?? "button[type='submit']";

  await page.goto(targetUrl, { waitUntil: "domcontentloaded", timeout: 60000 });

  if (username && password) {
    await page.fill(usernameSelector, username);
    await page.fill(passwordSelector, password);
    await Promise.all([
      page
        .waitForLoadState("networkidle", { timeout: 30000 })
        .catch(() => null),
      page.click(submitSelector),
    ]);
  }

  await page.waitForTimeout(postLoginWaitMs);

  return {
    finalUrl: page.url(),
    title: await page.title(),
    completedAt: new Date().toISOString(),
  };
}
