// IAM-01 users: public interface (specs/16 "## IAM-01"). The single identity table and its roles:
// `createUser`, `findByContact`, `getUser`, `setRoles`, `disableUser`, `markContactVerified`
// on the Users instance AP-00 builds with createUsers({ events }); routes `GET/PATCH /me`,
// `GET/POST/PATCH /users`, `/users/{id}/roles`, `POST /users/{id}/disable`; event `UserDisabled`.
//
// The `StepUpAction` `user_admin` is registered on IAM-01's behalf by AP-00 (wiring/iam.ts), as
// IAM-01 may not import IAM-09. `UserAnonymised` is published by IAM-10, which owns
// anonymisation (doc 14 §5). Not provided (confirm): a `WorkspaceProvisioner` implementation;
// WS-07 declares the port and AP-00 wires its `roleProvisioner`, and the specs give IAM-01 no
// mapping of its own.
export { actingRole, inRequest } from "./context.js";
export { normaliseEmail, normaliseMobile, uuidV7 } from "./normalise.js";
export { userJson, userRoutes } from "./routes.js";
export type { InviteSender, MeExtras, UserRoutesDeps } from "./routes.js";
export { DuplicateContactError, InvalidContactError, UserNotFoundError, createUsers, findUserIds, lockFactors, userNames } from "./users.js";
export type { CreateUserInput, ProfilePatch, User, UserPatch, UserStatus, Users, UsersDeps } from "./users.js";
