// Shared helpers of the first-party views (WEB-06, WEB-09, WEB-10): calls to domain API paths the
// contract does not type yet, failure messages, loading hooks, small controls and the summary
// thumbnail. *(confirm: specs/14 §7 names no shared view folder; this is one, `views/common`.)*
export { call, getJson, type Page, pageQuery, rowsOf } from "./http";
export { type Action, type Loaded, useAction, useCountdown, useLoad } from "./hooks";
export { fieldErrors, isForbidden, problemMessage } from "./problem";
export { SummaryThumbnail } from "./SummaryThumbnail";
export {
  Button,
  CheckField,
  Chip,
  type Column,
  copyText,
  DataTable,
  Loading,
  Modal,
  Notice,
  Panel,
  ProblemBanner,
  Section,
  SelectField,
  Tabs,
  TextField,
  type Tone,
} from "./ui";
