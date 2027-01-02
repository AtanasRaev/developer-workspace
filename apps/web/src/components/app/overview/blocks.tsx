import { Icon } from "@/components/ui/icon";
import { Component, createRef, type ReactNode } from "react";
// Capture the focused control before React removes it. A refresh elsewhere
// must leave the current focus alone.
export class Blocks extends Component<{ children: ReactNode; timerPending?: boolean }> {
  private project?: { href: string; heading: HTMLElement };
  private root = createRef<HTMLDivElement>();

  override getSnapshotBeforeUpdate() {
    const control = document.activeElement;
    if (!control || !this.root.current?.contains(control)) return null;
    const heading = control.closest('[data-slot="card"]')?.querySelector("h2");
    const timer = !!control.closest('[data-timer], [aria-labelledby="project-timer"]');
    const project = control.matches("[data-project-row] a") ? control.getAttribute("href") : null;
    return { control, heading, timer, project };
  }

  override componentDidUpdate(
    _props: unknown,
    _state: unknown,
    previous: ReturnType<Blocks["getSnapshotBeforeUpdate"]>,
  ) {
    // A timer check can temporarily remove a promoted project from the first five.
    if (this.project) {
      const { heading, href } = this.project;
      if (document.activeElement !== heading || !this.props.timerPending) {
        this.project = undefined;
        if (document.activeElement === heading) {
          const links =
            this.root.current?.querySelectorAll<HTMLAnchorElement>("[data-project-row] a");
          links?.forEach((link) => {
            if (link.getAttribute("href") === href) link.focus({ preventScroll: true });
          });
        }
      }
    }
    if (!previous || document.activeElement !== document.body) return;
    // Moving a keyed row can detach a focused link and immediately reinsert it.
    if (previous.control.isConnected) {
      if (previous.control instanceof HTMLElement && previous.control.closest("[data-project-row]"))
        previous.control.focus({ preventScroll: true });
      return;
    }
    const heading = previous.heading?.isConnected
      ? previous.heading
      : document.querySelector<HTMLElement>(previous.timer ? "#project-timer" : "main h1");
    if (heading) {
      heading.tabIndex = -1;
      if (this.props.timerPending && previous.project)
        this.project = { heading, href: previous.project };
      heading.focus();
    }
  }

  override render() {
    return (
      <div ref={this.root} className="grid min-w-0 grid-cols-1 gap-4 text-sm wrap-anywhere">
        {this.props.children}
      </div>
    );
  }
}

export function link(href: string, label: string) {
  return (
    <a className="inline-flex items-center gap-2 text-muted-foreground hover:underline" href={href}>
      {label} <Icon name="arrow" className="size-3.5" />
    </a>
  );
}
