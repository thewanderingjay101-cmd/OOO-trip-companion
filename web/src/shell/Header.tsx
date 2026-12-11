import { Icon } from './Icon.tsx';

/** The sticky top: eyebrow, title, subline, day strip and the Saved button. The old screens fill in the text. */
export function Header() {
  return (
    <header className="top">
      <div className="wrap">
        <div className="eyebrow" id="eyebrow">Trip</div>
        <h1 id="title">Plan</h1>
        <div className="sub" id="sub"></div>
        <div className="days" id="days" role="group" aria-label="Choose a day"></div>
        <button type="button" className="savedbtn" id="saved-btn" hidden aria-pressed="false" aria-label="Saved places and food">
          <Icon size={20} stroke="2"><path d="M6 3h12v18l-6-4-6 4z" /></Icon>
        </button>
      </div>
    </header>
  );
}

/** Where the screens draw (#view), and the pull-to-refresh hint. */
export function Main() {
  return (
    <>
      <main><div className="wrap" id="view"></div></main>
      <div className="ptr" id="ptr" role="status" aria-live="polite">
        <Icon size={16} stroke="2.4"><path d="M21 12a9 9 0 1 1-3-6.7" /><path d="M21 4v5h-5" /></Icon>
        <span id="ptr-t">Pull to refresh</span>
      </div>
    </>
  );
}
