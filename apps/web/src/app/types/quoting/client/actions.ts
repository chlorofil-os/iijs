// WEB-05 quoting: the `client` card's action `setContact` (doc 13 §5). Pure.
import { type CardActionDef, cardAction } from "@chlorofil-os/core";
import { t } from "../../../strings";
import { type ClientData, EMAIL, MOBILE } from "./data";

const setContact = cardAction({
  title: "Set the client's contact",
  description:
    "Sets the client's name, mobile number (10 digits) and e-mail. A member left out is kept; an empty string clears the mobile or e-mail.",
  inputSchema: {
    type: "object",
    properties: {
      name: { type: "string", maxLength: 120 },
      mobile: { type: "string", maxLength: 10 },
      email: { type: "string", maxLength: 254 },
    },
    additionalProperties: false,
  },
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
  run(data: ClientData, args) {
    let next: ClientData = data;
    if (args.name !== undefined) next = { ...next, name: args.name.trim() };
    if (args.mobile !== undefined) {
      const mobile = args.mobile.replace(/\D/g, "");
      if (mobile !== "" && !MOBILE.test(mobile)) throw new Error(t("client.mobileInvalid"));
      const { mobile: _m, ...rest } = next;
      next = mobile === "" ? rest : { ...rest, mobile };
    }
    if (args.email !== undefined) {
      const email = args.email.trim();
      if (email !== "" && !EMAIL.test(email)) throw new Error(t("client.emailInvalid"));
      const { email: _e, ...rest } = next;
      next = email === "" ? rest : { ...rest, email };
    }
    const changed = JSON.stringify(next) !== JSON.stringify(data);
    return { data: changed ? next : data, result: { changed } };
  },
});

export const clientActions: Readonly<Record<string, CardActionDef<ClientData>>> = { setContact };
