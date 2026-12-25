// WEB-01 host (specs/19 "## WEB-01"): the entry of apps/web. It loads the theme tokens and the
// styles, fetches the runtime configuration, runs the client version check (WEB-11) and mounts
// the shell. Card types of the units above the host are registered here, before the mount, as
// those units are built.
import "@chlorofil-os/react/theme.css";
import "../index.css";
import { api, configureApiClient, NETWORK_CODE, ProblemError } from "./api-client";
import { assistantOptions } from "./assistant-ui";
import { authRouteOf, getMe, signOut, installAuthUi, mountAuthRoute } from "./auth-ui";
import { addSignOutEntries, ensureCards, loadConfig, mountApp, registerSignOut, t } from "./host";
import { isQuoteVerifyRoute, mountQuoteVerify } from "./quote-verify";
import { isQuoteSharedRoute, mountQuoteShared } from "./quote-shared";
import { registerServiceWorker, startPwa } from "./pwa";
import { loadBundle } from "./tariff-cache";
import { canCalculate, registerQuotingTypes, setQuoteAccess } from "./types/quoting";
import { ACCOUNT_TYPE, registerAccountType } from "./types/account";
import { registerAdminTypes } from "./types/admin";
import { operationCards, registerOperationTypes } from "./types/operations";
import { registerStatementType } from "./types/statement";
import { registerTariffBoardTypes, TARIFF_ROOT_TYPE } from "./types/tariff-board";

/** The blocking screen of a start that failed: the only thing on the page, with nothing mounted. */
function showCannotStart(el: HTMLElement): void {
  const title = document.createElement("h1");
  title.className = "text-xl font-semibold";
  title.textContent = t("start.failedTitle");
  const body = document.createElement("p");
  body.className = "mt-2 text-muted-foreground";
  body.textContent = t("start.failedBody");
  const screen = document.createElement("main");
  screen.setAttribute("role", "alert");
  screen.className = "flex min-h-screen flex-col items-center justify-center bg-background p-6 text-center text-foreground";
  screen.append(title, body);
  el.replaceChildren(screen);
}

/** The loading state shown only while `/app-config` is fetched (WEB-11 behaviour 1). */
function showLoading(el: HTMLElement): void {
  const screen = document.createElement("main");
  screen.setAttribute("aria-busy", "true");
  screen.className = "flex min-h-screen items-center justify-center bg-background p-6 text-muted-foreground";
  screen.textContent = t("start.loading");
  el.replaceChildren(screen);
}

/**
 * Adds the cards of the person's roles; offline the workspace keeps those it has. The answer of a sign-in account that was
 * linked (`?oauth=`) is shown on the account card.
 */
async function addRoleCards(mount: ReturnType<typeof mountApp>): Promise<void> {
  const show = new URLSearchParams(window.location.search).has("oauth") ? ACCOUNT_TYPE : undefined;
  try {
    const { roles } = await getMe();
    const tariff = roles.some((role) => role === "tariff_admin" || role === "super_admin") ? [{ type: TARIFF_ROOT_TYPE }] : [];
    const id = await ensureCards(mount, [...operationCards(roles), ...tariff, { type: ACCOUNT_TYPE }], show);
    if (id !== undefined) mount.focusCard(id);
    if (new URLSearchParams(window.location.search).get("oauth") === "done") window.history.replaceState(window.history.state, "", `/${window.location.hash}`);
  } catch (error) {
    if (!(error instanceof ProblemError)) throw error;
  }
}

/**
 * Starts the app: config.json, the WEB-11 version check, the WEB-06 hooks of the api-client, then
 * either an auth screen (WEB-06 routes, no shell) or the shell, then the service worker.
 */
async function start(el: HTMLElement): Promise<void> {
  const config = await loadConfig();
  configureApiClient({ baseUrl: config.apiBase });
  showLoading(el);
  if ((await startPwa()) === "reload") return;
  installAuthUi();
  el.replaceChildren();
  const authRoute = authRouteOf(window.location.pathname);
  if (isQuoteVerifyRoute(window.location.pathname)) {
    mountQuoteVerify(el);
  } else if (isQuoteSharedRoute(window.location.pathname)) {
    mountQuoteShared(el);
  } else if (authRoute === undefined) {
    try {
      const { modules, quote_conversion } = (await api.get("/me/capabilities")).data;
      setQuoteAccess(modules, quote_conversion);
    } catch (error) {
      if (!(error instanceof ProblemError) || error.code !== NETWORK_CODE) throw error;
      setQuoteAccess([]);
    }
    if (canCalculate()) await loadBundle();
    registerQuotingTypes();
    registerTariffBoardTypes();
    registerAdminTypes();
    registerOperationTypes();
    registerStatementType();
    registerAccountType();
    addSignOutEntries();
    // WEB-12: the assistant held to its scope and tool allow-list; it reaches the registry once booted.
    let mounted: ReturnType<typeof mountApp> | undefined;
    const assistant = await assistantOptions(config, () => mounted?.commands);
    const mount = mountApp(el, config, { assistant });
    mounted = mount;
    void registerSignOut(mount, signOut);
    void addRoleCards(mount);
  } else {
    mountAuthRoute(el, authRoute);
  }
  void registerServiceWorker();
}

const root = document.getElementById("root");
if (!root) throw new Error("index.html has no #root element");

// A missing or invalid config.json stops here, before anything is mounted.
try {
  await start(root);
} catch (error) {
  console.error("calc-v2: the app could not start.", error);
  showCannotStart(root);
}
