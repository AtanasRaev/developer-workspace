import { useLayoutEffect, useRef, type MouseEvent } from "react";

// A refresh can move another action under the pointer. A press can span the whole delay.
const pointerDelayMs = 500;

export function useRowPointerGuard(list: string) {
  const previousList = useRef(list);
  const allowPointerAt = useRef(0);
  const pressedAt = useRef(0);
  useLayoutEffect(() => {
    if (previousList.current === list) return;
    previousList.current = list;
    allowPointerAt.current = performance.now() + pointerDelayMs;
  }, [list]);

  return {
    onPointerDownCapture() {
      pressedAt.current = performance.now();
    },
    onClickCapture(event: MouseEvent<HTMLElement>) {
      if (
        event.detail &&
        pressedAt.current < allowPointerAt.current &&
        (event.target as Element).closest("button")
      )
        event.stopPropagation();
    },
  };
}
