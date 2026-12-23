// WEB-05 quoting: the `quote` card's views. The tile renders from the summary; the full view is
// the calculator (views/calculator). Views import the pure parts, never the reverse.
import { fromReact } from "@chlorofil-os/react";
import { Calculator } from "../calculator/Calculator";
import { LeafTile } from "../tile";

export const quoteThumbnail = fromReact(LeafTile);
export const quoteFull = fromReact(Calculator);
