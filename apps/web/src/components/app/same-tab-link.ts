export function sameTabLink(event: MouseEvent) {
  if (event.button || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
  const link = (event.target as Element).closest<HTMLAnchorElement>("a[href]");
  if (link && (!link.target || link.target === "_self") && !link.hasAttribute("download"))
    return link;
}
