import { Search } from '../App.tsx';

export function PeopleScreen() {
  return (
    <>
      <div className="top">
        <div className="title"><h1>People</h1><p className="sub">Find someone by email or name, then open their record across every trip.</p></div>
        <Search />
      </div>
      <section className="card"><p className="sub" style={{ margin: 0 }}>Use the search box to find a person. People also open from the Who column on Today and from a case.</p></section>
    </>
  );
}
