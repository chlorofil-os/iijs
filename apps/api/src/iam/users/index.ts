// IAM-01 users: public interface (specs/16 "## IAM-01"). The single identity table and its roles:
// `createUser`, `findByContact`, `getUser`, `setRoles`, `disableUser`, `markContactVerified`
// on the Users instance AP-00 builds with createUsers({ events }); routes `GET/PATCH /me`,
// `GET/POST/PATCH /users`, `/users/{id}/roles`, `POST /users/{id}/disable`; event `UserDisabled`.
//
// Not wired yet (confirm): the `WorkspaceProvisioner` implementation (the port is declared by
// WS-07, which does not declare it yet) and the `StepUpAction` registration of `user_admin`
// (IAM-09 registry, not built; the AP-18 matrix already names the action per route).
export { actingRole, inRequest } from "./context.js";
export { normaliseEmail, normaliseMobile, uuidV7 } from "./normalise.js";
export { userJson, userRoutes } from "./routes.js";
export type { InviteSender, MeExtras, UserRoutesDeps } from "./routes.js";
export { DuplicateContactError, InvalidContactError, UserNotFoundError, createUsers, findUserIds, lockFactors, userNames } from "./users.js";
export type { CreateUserInput, ProfilePatch, User, UserPatch, UserStatus, Users, UsersDeps } from "./users.js";
