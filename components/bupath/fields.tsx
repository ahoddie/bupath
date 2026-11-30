"use client";

import { useEffect, useId, useRef, useState } from "react";
import { Check, ChevronDown, Search, X } from "lucide-react";
import { SW } from "./ui";

function useOutside(open: boolean, close: () => void) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const down = (e: PointerEvent) => { if (!ref.current?.contains(e.target as Node)) close(); };
    const key = (e: KeyboardEvent) => { if (e.key === "Escape") close(); };
    addEventListener("pointerdown", down);
    addEventListener("keydown", key);
    return () => { removeEventListener("pointerdown", down); removeEventListener("keydown", key); };
  }, [open, close]);
  return ref;
}

/** Long lists get a search box at the top; typing "fall 24" finds Fall 2024. */
const SEARCH_AT = 9;
const matches = (o: string, q: string) => q.trim().toLowerCase().split(/\s+/).every((w) => o.toLowerCase().includes(w));

export function Listbox({ label, value, options, onChange, placeholder = "Choose" }: { label: string; value: string; options: string[]; onChange: (v: string) => void; placeholder?: string }) {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const close = () => { setOpen(false); setQ(""); };
  const ref = useOutside(open, close);
  const pop = useRef<HTMLDivElement>(null);
  const id = useId();
  const searchable = options.length >= SEARCH_AT;
  const shown = q ? options.filter((o) => matches(o, q)) : options;
  const pick = (o: string) => { onChange(o); close(); };
  useEffect(() => {
    if (open) pop.current?.querySelector<HTMLElement>("[aria-selected=true]")?.scrollIntoView({ block: "nearest" });
  }, [open]);
  return (
    <div className="field">
      <span className="fl" id={id}>{label}</span>
      <div className={`lb${open ? " open" : ""}`} ref={ref}>
        <button type="button" aria-haspopup="listbox" aria-expanded={open} aria-labelledby={`${id} ${id}-v`} onClick={() => (open ? close() : setOpen(true))}>
          <span id={`${id}-v`} className={value ? "v" : "v mu"}>{value || placeholder}</span><ChevronDown className="chev" strokeWidth={SW} />
        </button>
        {open && (
          <div className="pop" ref={pop}>
            {searchable && (
              <label className="lb-q">
                <Search strokeWidth={SW} />
                <input autoFocus value={q} placeholder={`Search ${label.toLowerCase()}`} aria-label={`Search ${label.toLowerCase()}`} autoComplete="off"
                  onChange={(e) => setQ(e.target.value)}
                  onKeyDown={(e) => { if (e.key === "Enter" && shown[0]) { e.preventDefault(); pick(shown[0]); } }} />
              </label>
            )}
            <div role="listbox" aria-labelledby={id}>
              {shown.map((o) => (
                <button type="button" key={o} className="opt" role="option" aria-selected={o === value} onClick={() => pick(o)}>
                  {o}<Check className="ok" strokeWidth={SW} />
                </button>
              ))}
              {!shown.length && <div className="opt" aria-disabled="true">Try another search</div>}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

export type ComboOption = { id: string; label: string; note?: string; disabled?: string };

export function Combobox({ label, values, options, onChange, placeholder, chipNote }: { label: string; values: string[]; options: ComboOption[]; onChange: (v: string[]) => void; placeholder: string; chipNote?: (id: string, i: number) => string | undefined }) {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const ref = useOutside(open, () => setOpen(false));
  const id = useId();
  const hits = options.filter((o) => !values.includes(o.id) && o.label.toLowerCase().includes(q.trim().toLowerCase()));
  const byId = (v: string) => options.find((o) => o.id === v);
  return (
    <div className="field">
      <label className="fl" htmlFor={id}>{label}</label>
      <div className={`cb${open ? " open" : ""}`} ref={ref}>
        <div className="fld">
          {values.map((v, i) => (
            <span className="chip" key={v}>{byId(v)?.label}{chipNote?.(v, i) && <span className="chip-n"> · {chipNote(v, i)}</span>}<button type="button" aria-label={`Remove ${byId(v)?.label}`} onClick={() => onChange(values.filter((x) => x !== v))}><X strokeWidth={SW} /></button></span>
          ))}
          <input id={id} value={q} placeholder={placeholder} role="combobox" aria-expanded={open} aria-controls={`${id}-l`} autoComplete="off"
            onFocus={() => setOpen(true)} onClick={() => setOpen(true)} onBlur={(e) => { if (!ref.current?.contains(e.relatedTarget as Node)) setOpen(false); }} onChange={(e) => { setQ(e.target.value); setOpen(true); }}
            onKeyDown={(e) => {
              if (e.key === "Enter" && hits[0] && !hits[0].disabled) { e.preventDefault(); onChange([...values, hits[0].id]); setQ(""); setOpen(false); }
              if (e.key === "Backspace" && !q && values.length) onChange(values.slice(0, -1));
            }} />
        </div>
        {open && (
          <div className="pop" role="listbox" id={`${id}-l`} onPointerDown={(e) => e.preventDefault()}>
            {hits.map((o) => (
              <button type="button" key={o.id} className="opt" role="option" aria-selected={false} aria-disabled={!!o.disabled}
                onClick={() => { if (o.disabled) return; onChange([...values, o.id]); setQ(""); setOpen(false); }}>
                {o.label}{o.disabled ? <span className="why">{o.disabled}</span> : o.note ? <span className="why">{o.note}</span> : null}
              </button>
            ))}
            {!hits.length && <div className="opt" aria-disabled="true">{q ? "Try another name" : "Every program is added"}</div>}
          </div>
        )}
      </div>
    </div>
  );
}

export function Checkbox({ checked, onChange, children }: { checked: boolean; onChange: (v: boolean) => void; children: React.ReactNode }) {
  return (
    <label className="chk">
      <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} />
      <span className="bx"><Check strokeWidth={2.5} /></span>
      {children}
    </label>
  );
}
