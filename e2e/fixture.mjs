// Only for the short-lived local API listeners from isolated.sh.
import assert from "node:assert/strict";

export async function signIn(port) {
  assert.equal(process.env.CALC_ISOLATED_TEST, "1");
  assert.equal(process.env.NODE_ENV, "development");
  const origin = "http://127.0.0.1:" + port;
  let token;
  async function call(method, path, body, expected = 200) {
    const headers = { origin };
    if (token) headers.authorization = "Bearer " + token;
    if (body !== undefined && !(body instanceof FormData)) {
      headers["content-type"] = "application/json";
      body = JSON.stringify(body);
    }
    const response = await fetch(origin + "/api/v1" + path, { headers, method, body, redirect: "error" });
    const json = response.status === 204 ? undefined : await response.json();
    assert.equal(response.status, expected, method + " " + path + " " + response.status + " " +
      (json?.code ?? "") + " " + JSON.stringify(json?.errors ?? {}).slice(0, 460));
    return json;
  }
  const auth = await call("POST", "/auth/dev/sign-in", { kind: "bearer" });
  assert.ok(auth.access_token);
  token = auth.access_token;
  return call;
}
