import { useEffect, useLayoutEffect, useRef, type RefObject } from 'react';
export const TAIL_SLACK_PX = 48;
/** The existing host policy: place a newly opened conversation at tail, then respect reading position. */
export function useChatTailScroll(bottom:RefObject<HTMLElement|null>,scrollIdentity:string,messageCount:number|undefined,sending:boolean,taskProgress:number|undefined,followTail:boolean,reducedMotion:boolean) {
 const scrollPlacement=useRef<{identity:string;placed:boolean;update?:readonly [number|undefined,boolean,number|undefined]}>({identity:'',placed:false});
  useLayoutEffect(() => {
    if (scrollPlacement.current.identity !== scrollIdentity) {
      scrollPlacement.current = { identity: scrollIdentity, placed: false };
    }
    if (!scrollPlacement.current.placed && messageCount && bottom.current) {
      bottom.current.scrollIntoView({ behavior: "instant" });
      scrollPlacement.current.placed = true;
      scrollPlacement.current.update = [messageCount, sending, taskProgress];
    }
  }, [scrollIdentity, messageCount, sending, taskProgress]);

  useEffect(() => {
    const update = [messageCount, sending, taskProgress] as const;
    // Initial placement also consumes this update, including effect replay.
    if (scrollPlacement.current.update?.every((value, index) => Object.is(value, update[index]))) return;
    scrollPlacement.current.update = update;
    // Follow new output only while the reader has not scrolled away from the end.
    if (!followTail) return;
    bottom.current?.scrollIntoView({ behavior: reducedMotion ? "instant" : "smooth" });
  }, [scrollIdentity, messageCount, sending, taskProgress, followTail, reducedMotion]);

}
