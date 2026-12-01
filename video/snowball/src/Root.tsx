import { Composition } from "remotion";
import { fps } from "./config";
import { Snowball } from "./Snowball";
import { timeline } from "./timing";

const { total } = timeline();

export const Root = () => (
  <>
    <Composition id="Snowball-9x16" component={Snowball} durationInFrames={total} fps={fps} width={1080} height={1920} />
    <Composition id="Snowball-16x9" component={Snowball} durationInFrames={total} fps={fps} width={1920} height={1080} />
  </>
);
