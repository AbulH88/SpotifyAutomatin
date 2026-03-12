import { chromium } from "playwright";
import { config } from "./config.js";

export class BrowserPool {
  constructor() {
    this.browsers = [];
    this.initialized = false;
  }

  async init() {
    if (this.initialized) return;
    const launches = [];
    for (let i = 0; i < config.browserPoolSize; i += 1) {
      launches.push(
        chromium.launch({
          headless: config.headless,
        }),
      );
    }

    const instances = await Promise.all(launches);
    this.browsers = instances.map((browser, idx) => ({
      id: idx,
      browser,
      activeContexts: 0,
    }));
    this.initialized = true;
  }

  pickBrowser() {
    if (this.browsers.length === 0) {
      throw new Error("Browser pool is not initialized.");
    }

    return this.browsers.reduce((best, item) =>
      item.activeContexts < best.activeContexts ? item : best,
    );
  }

  async runWithContext(contextOptions, fn) {
    await this.init();
    const holder = this.pickBrowser();
    holder.activeContexts += 1;

    let context;
    try {
      context = await holder.browser.newContext(contextOptions);
      const page = await context.newPage();
      return await fn(page);
    } finally {
      if (context) {
        await context.close();
      }
      holder.activeContexts -= 1;
    }
  }

  async close() {
    await Promise.all(this.browsers.map((item) => item.browser.close()));
    this.browsers = [];
    this.initialized = false;
  }
}
