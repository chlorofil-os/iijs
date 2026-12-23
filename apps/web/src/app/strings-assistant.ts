// The wording of the assistant's rules (WEB-12 assistant-ui), in English. Kept apart from
// strings.ts so the unit adds its texts without touching the host's list; strings.ts spreads it
// into its catalogue, so every key here is a `StringKey` for `t`. The refusals are read by the user
// (the assistant's transcript) and by the model (the tool result), so they say what to do instead.

export const ASSISTANT_STRINGS = {
  "assistant.refusedTitle": "Not allowed for the assistant",
  "assistant.refusedDescription":
    "Stands in for a call the assistant may not make; it changes nothing and always refuses.",
  "assistant.refusal.notAllowed":
    "The assistant cannot make this change. It can fill in quotes, clients and vehicles and calculate; you can make this change yourself.",
  "assistant.refusal.figures":
    "The assistant cannot write premiums or saved-quote details. It fills in the inputs and calculates; Get Quotation is yours to press.",
  "assistant.refusal.declined":
    "This change would also clear what was entered, and it was declined, so nothing was changed. Ask before trying it another way.",
  "assistant.confirm.erases": "{title}: this also clears {fields}",
  "assistant.refusal.scope":
    "The assistant works inside a book, a client or a vehicle. Add it there to ask about quotes.",
} as const;
