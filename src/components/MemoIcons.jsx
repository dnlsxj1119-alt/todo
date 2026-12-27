const PATHS = {
  check: <><rect x="4" y="4" width="16" height="16" rx="4" /><path d="M8.5 12.5l2.5 2.5 4.5-5.5" /></>,
  toggle: <><path d="M4 5.5l5 3.5-5 3.5z" fill="currentColor" /><path d="M13 9h7M13 14h7M13 19h7" /></>,
  copy: <><rect x="9" y="9" width="11" height="12" rx="2" /><path d="M5 15H4V5a2 2 0 0 1 2-2h9v2" /></>,
  pin: <path d="M9 3h6l-1 7 4 4H6l4-4zM12 14v7" />,
  trash: <path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13" />,
};
export function Icon({ name }) {
  return (
    <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor"
      strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{PATHS[name]}</svg>
  );
}
export function IconBtn({ name, label, active, children, ...rest }) {
  return (
    <button type="button" className={`memo-icon-btn ${active ? 'memo-icon-btn--on' : ''}`} title={label} aria-label={label} {...rest}>
      {children ?? <Icon name={name} />}
    </button>
  );
}
