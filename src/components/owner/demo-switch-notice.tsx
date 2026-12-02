import { Notice } from "./owner-ui";

/** Demo environment, plate operator only: back to the shop list, where „Demo starten“ moves the plate to the next shop. */
export function DemoSwitchNotice() {
  return <Notice actions={<a className="ow-btn ow-btn--secondary ow-btn--sm" href="/operator">Anderes Geschäft</a>}><p>Das ist eine Demo.</p></Notice>;
}
