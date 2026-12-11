import { Icon } from './Icon.tsx';

/** The chat bar: sends to the trip inbox from every tab but Me; the clock button opens Messages. */
export function ChatBar() {
  return (
    <form className="chatbar" id="chatbar" hidden autoComplete="off">
      <div className="chat-in">
        <div className="chat-re" id="chat-re" hidden></div>
        <p className="chat-toast" id="chat-toast" role="status" aria-live="polite" hidden></p>
        <div className="chat-ask" id="chat-ask" hidden></div>
        <button type="button" className="chat-wait" id="chat-wait" data-apply-open="" hidden></button>
        <div className="chat-row">
          <button type="button" className="chat-hist" id="chat-hist" aria-label="Messages">
            <Icon size={20} stroke="2.1"><path d="M3 12a9 9 0 1 0 3-6.7L3 8" /><path d="M3 3v5h5M12 7v5l3 2" /></Icon>
            <span className="badge" id="chat-badge" hidden></span>
          </button>
          <label htmlFor="chat-text" className="sr">Message to the trip</label>
          <div className="chat-box">
            <button type="button" className="chat-add" id="chat-add" aria-label="Send a photo or file" hidden>
              <Icon size={20} stroke="2.4" join={false}><path d="M12 5v14M5 12h14" /></Icon>
            </button>
            <textarea id="chat-text" rows={1} maxLength={4000} placeholder="Suggest a change to the trip…" enterKeyHint="send"></textarea>
            <button type="submit" className="chat-go" id="chat-go" aria-label="Send">
              <Icon size={18} stroke="2.4"><path d="M5 12h14M13 6l6 6-6 6" /></Icon>
            </button>
          </div>
        </div>
      </div>
    </form>
  );
}

/** The bottom sheet host, and the photo and file pickers the chat bar's + opens (task 30). */
export function SheetAndPickers() {
  return (
    <>
      <div className="sheet" id="sheet" hidden></div>
      <input type="file" id="up-cam" accept="image/*" capture="environment" hidden />
      <input type="file" id="up-lib" accept="image/*" hidden />
      <input type="file" id="up-file" accept="application/pdf,image/*" hidden />
    </>
  );
}
