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

export async function createSpotifyAccount(page, payload) {
  const { email, password, username, gender, day, month, year } = payload;

  await page.goto("https://www.spotify.com/signup", {
    waitUntil: "networkidle",
    timeout: 60000,
  });

  // Step 1: Email
  await page.fill("#username", email);
  await page.waitForTimeout(500); // Small human delay
  
  // Try more specific click for the first "Next" button
  await page.click('button[data-encore-id="buttonPrimary"]');

  // Step 2: Password
  // Use a more flexible wait that looks for ID or placeholder
  await page.waitForSelector('#new-password, input[type="password"]', { state: "visible", timeout: 45000 });
  await page.fill('#new-password', password);
  await page.waitForTimeout(500);
  await page.click('button[data-encore-id="buttonPrimary"]');

  // Step 3: Name, Date of Birth, and Gender
  await page.waitForSelector("#displayName", { state: "visible", timeout: 30000 });
  await page.fill("#displayName", username);

  await page.fill("#day", day.toString());
  await page.selectOption("#month", month.toString());
  await page.fill("#year", year.toString());

  // Gender selection
  const genderMap = {
    male: "gender_option_male",
    female: "gender_option_female",
    prefer_not_to_say: "gender_option_prefer_not_to_say",
  };
  const targetGenderId = genderMap[gender] || "gender_option_prefer_not_to_say";
  await page.click(`label[for="${targetGenderId}"]`);

  // Next after details
  await page.click('[data-encore-id="buttonPrimary"]');

  // Step 4: Final Signup (Terms/Marketing page)
  await page.waitForSelector('[data-testid="submit"]', { state: "visible", timeout: 30000 });
  await page.click('[data-testid="submit"]');

  // Wait for navigation or success indicator (dashboard or premium page)
  // If we are still on the signup page after 30s, it's a failure
  await page.waitForURL((url) => !url.href.includes('signup'), { timeout: 45000 });

  const finalUrl = page.url();
  if (finalUrl.includes('signup')) {
    throw new Error("Signup failed: Still on signup page after clicking submit.");
  }

  return {
    email,
    username,
    status: "created",
    finalUrl: finalUrl,
    completedAt: new Date().toISOString(),
  };
}

export async function playSpotifyTrack(page, payload) {
  const { username, password, targetUrl, durationMs = 35000 } = payload;

  // 1. Login
  await page.goto("https://accounts.spotify.com/en/login", {
    waitUntil: "networkidle",
    timeout: 60000,
  });

  await page.fill("#login-username", username);
  await page.fill("#login-password", password);
  await page.click("#login-button");

  // Wait for login success
  await page.waitForURL("**/wrapper/**", { timeout: 30000 }).catch(() => null);

  // 2. Go to Track/Playlist
  await page.goto(targetUrl, { waitUntil: "networkidle", timeout: 60000 });

  // 3. Play
  const playSelectors = [
    '[data-testid="play-button"]',
    '[data-encore-id="buttonPrimary"]',
    'button[aria-label*="Play"]',
  ];

  let played = false;
  for (const selector of playSelectors) {
    try {
      await page.waitForSelector(selector, { timeout: 5000 });
      await page.click(selector);
      played = true;
      break;
    } catch (e) {
      continue;
    }
  }

  if (!played) {
    throw new Error("Could not find play button");
  }

  // Stay on page for the duration to count as a play
  await page.waitForTimeout(durationMs);

  return {
    action: "play",
    targetUrl,
    account: username,
    status: "playing",
    durationSec: durationMs / 1000,
    completedAt: new Date().toISOString(),
  };
}
