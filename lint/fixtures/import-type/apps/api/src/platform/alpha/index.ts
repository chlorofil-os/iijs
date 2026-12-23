// Upward through an import type: platform (layer 1) names a type of iam (layer 2).
export type Owner = import("../../iam/users/index.js").User;

export type Alpha = { id: string };
