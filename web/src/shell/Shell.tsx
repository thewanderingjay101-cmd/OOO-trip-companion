import { ChatBar, SheetAndPickers } from './ChatBar.tsx';
import { Header, Main } from './Header.tsx';
import { TabBar } from './TabBar.tsx';

/** The app shell, in the template's order. Same ids, classes and labels as app/template.html's JF-SHELL block,
 *  so the old screens and Beta QA find everything where it was (web/tests/shell_markup.test.mjs checks). */
export function Shell() {
  return (
    <>
      <Header />
      <Main />
      <ChatBar />
      <SheetAndPickers />
      <TabBar />
    </>
  );
}
