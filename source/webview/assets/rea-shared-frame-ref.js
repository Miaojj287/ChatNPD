function samePropFields(previous, next) {
  if (previous === next) return true;
  if (previous == null || next == null || typeof previous !== "object" || typeof next !== "object") return false;
  const keys = Reflect.ownKeys(previous);
  return keys.length === Reflect.ownKeys(next).length &&
    keys.every((key) => Object.hasOwn(next, key) && Object.is(previous[key], next[key]));
}

/** Preserve the original shared frame owner when only its renderer props change. */
export function useSharedFrameAnchor(React, { scope, family, frameKey, ownerId, rendererProps }) {
  const latestProps = React.useRef(rendererProps);
  latestProps.current = rendererProps;
  const mounted = React.useRef(null);

  const anchorRef = React.useCallback((anchor) => {
    if (anchor == null) return;
    const controller = scope.get(family, frameKey);
    const attachment = { anchor, controller, props: latestProps.current };
    mounted.current = attachment;
    controller.attach(ownerId, anchor, attachment.props);
    return () => {
      if (mounted.current !== attachment) return;
      mounted.current = null;
      controller.detach(ownerId);
    };
  }, [scope, family, frameKey, ownerId]);

  React.useLayoutEffect(() => {
    const attachment = mounted.current;
    // A new props wrapper with the same fields does not need a publication.
    // Nested values and callbacks retain their original identity semantics.
    if (attachment == null || samePropFields(attachment.props, rendererProps)) return;
    attachment.props = rendererProps;
    attachment.controller.attach(ownerId, attachment.anchor, rendererProps);
  }, [anchorRef, ownerId, rendererProps]);

  return anchorRef;
}
