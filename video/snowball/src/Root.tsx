import { Composition } from "remotion";
import { fps, variants, type VariantId } from "./config";
import { Snowball } from "./Snowball";
import { timeline } from "./timing";

const formats = [
  { name: "9x16", width: 1080, height: 1920 },
  { name: "16x9", width: 1920, height: 1080 },
];

/** One composition per variant and format, all from the same scenes: Snowball-<variant>-<format>. */
export const Root = () => (
  <>
    {(Object.keys(variants) as VariantId[]).flatMap(id =>
      formats.map(fm => (
        <Composition key={`${id}-${fm.name}`} id={`Snowball-${id}-${fm.name}`} component={Snowball} defaultProps={{ variant: id }} durationInFrames={timeline(variants[id]).total} fps={fps} width={fm.width} height={fm.height} />
      )),
    )}
  </>
);
