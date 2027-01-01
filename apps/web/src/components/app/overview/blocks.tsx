import { Component, createRef, type ReactNode } from "react";
// Capture the focused control before React removes it. A refresh elsewhere
// must leave the current focus alone.
export class Blocks extends Component<{ children: ReactNode }> {
  private root = createRef<HTMLDivElement>();

  override getSnapshotBeforeUpdate() {
    const control = document.activeElement;
    if (!control || !this.root.current?.contains(control)) return null;
    const heading = control.closest('[data-slot="card"]')?.querySelector("h2");
    const timer = !!control.closest('[data-timer], [aria-labelledby="project-timer"]');
    return { control, heading, timer };
  }

  override componentDidUpdate(
    _props: unknown,
    _state: unknown,
    previous: ReturnType<Blocks["getSnapshotBeforeUpdate"]>,
  ) {
    if (!previous || previous.control.isConnected || document.activeElement !== document.body)
      return;
    const heading = previous.heading?.isConnected
      ? previous.heading
      : document.querySelector<HTMLElement>(previous.timer ? "#project-timer" : "main h1");
    if (heading) {
      heading.tabIndex = -1;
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
    <a className="text-sm text-muted-foreground hover:underline" href={href}>
      {label} <span aria-hidden="true">→</span>
    </a>
  );
}
