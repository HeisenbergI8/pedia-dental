import { useState } from "react";

/**
 * For a dialog opened from state, with no DialogTrigger: puts the keyboard back on the button that opened it. Radix
 * returns focus only to a trigger, so without one it is lost. Call it in the component that mounts with the dialog,
 * and pass the result to DialogContent's onCloseAutoFocus.
 */
export function useReturnFocus() {
  const [opener] = useState(() => document.activeElement);
  return (e: Event) => {
    e.preventDefault();
    if (opener instanceof HTMLElement) opener.focus();
  };
}
