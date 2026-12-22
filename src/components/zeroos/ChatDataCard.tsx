import React, { useId, useState } from 'react';
import { chatDataCardText, summarizeChatCardForm, type ChatCardForm, type ChatDataCardSpec } from '../../../shared/contracts/chatDataCard';

function CardForm({ form }: { form: ChatCardForm }) {
  const id = useId();
  const [values, setValues] = useState(() => new Map<string, string>());
  const [review, setReview] = useState<ReturnType<typeof summarizeChatCardForm>>();
  const [invalid, setInvalid] = useState(false);
  const update = (field: string, value: string) => {
    setValues(previous => new Map(previous).set(field, value));
    setReview(undefined);
    setInvalid(false);
  };
  return <form className="grid gap-3 rounded-lg border border-border p-3" autoComplete="off" onSubmit={event => event.preventDefault()}>
    <h4 className="font-semibold">{form.title}</h4>
    {form.fields.map(field => <div className="grid gap-1" key={field.id}>
      <label className="text-sm" htmlFor={`${id}-${field.id}`}>{field.label}</label>
      {field.kind === 'choice'
        ? <select id={`${id}-${field.id}`} className="min-w-0 rounded-md border border-border bg-panel px-2 py-1"
            value={values.get(field.id) ?? ''} onChange={event => update(field.id, event.target.value)}>
            <option value="">Choose an option</option>
            {field.choices.map(choice => <option key={choice} value={choice}>{choice}</option>)}
          </select>
        : <input id={`${id}-${field.id}`} className="min-w-0 rounded-md border border-border bg-panel px-2 py-1"
            type="text" value={values.get(field.id) ?? ''} maxLength={120} onChange={event => update(field.id, event.target.value)} />}
    </div>)}
    <div className="flex flex-wrap gap-3 text-sm">
      <button type="button" className="rounded-md border border-border px-3 py-1.5" onClick={() => {
        try { setReview(summarizeChatCardForm(form, values)); setInvalid(false); }
        catch { setReview(undefined); setInvalid(true); }
      }}>Review answers</button>
      <button type="button" className="rounded-md border border-border px-3 py-1.5" onClick={() => {
        setValues(new Map()); setReview(undefined); setInvalid(false);
      }}>Clear</button>
    </div>
    {invalid && <p role="status" className="text-sm">One or more answers are invalid.</p>}
    {review && (review.length
      ? <dl aria-live="polite" className="grid gap-2 border-t border-border pt-2 text-sm">
          {review.map(({ label, value }, index) => <div key={index} className="min-w-0">
            <dt className="font-medium">{label}</dt><dd className="break-words">{value}</dd>
          </div>)}
        </dl>
      : <p role="status" className="text-sm">Enter or choose an answer first.</p>)}
  </form>;
}

export function ChatDataCard({ card }: { card: ChatDataCardSpec }) {
  const titleId = useId();
  return <section aria-labelledby={titleId} className="my-2 grid min-w-0 gap-3 rounded-lg border border-border bg-panel p-3">
    <h3 id={titleId} className="break-words text-base font-semibold">{card.title}</h3>
    {card.blocks.map((block, index) => {
      if (block.kind === 'text') return <p key={index} className="break-words text-sm">{block.text}</p>;
      if (block.kind === 'table') return <div key={index} className="min-w-0 overflow-x-auto">
        <table className="w-full border-collapse text-left text-sm">
          <thead><tr>{block.headers.map((label, column) => <th key={column} scope="col" className="border-b border-border px-2 py-1.5 font-medium">{label}</th>)}</tr></thead>
          <tbody>{block.rows.map((row, rowIndex) => <tr key={rowIndex}>
            {row.map((cell, column) => <td key={column} className="border-b border-border px-2 py-1.5">{cell}</td>)}
          </tr>)}</tbody>
        </table>
      </div>;
      if (block.kind === 'chart') {
        const min = Math.min(0, ...block.values.map(point => point.value));
        const max = Math.max(0, ...block.values.map(point => point.value));
        const range = max - min || 1;
        return <figure key={index} className="grid gap-2">
          <figcaption className="font-medium">{block.title}</figcaption>
          <ul className="grid gap-2 text-sm">
            {block.values.map(({ label, value }, point) => <li key={point} className="grid gap-1">
              <div className="flex justify-between gap-2"><span className="min-w-0 break-words">{label}</span><span className="tabular-nums">{value}</span></div>
              <div aria-hidden="true" className="relative h-2 overflow-hidden rounded-full bg-current/10">
                <span className={`absolute inset-y-0 ${value < 0 ? 'bg-fail' : 'bg-ready'}`}
                  style={{ left: `${100 * (Math.min(value, 0) - min) / range}%`, width: `${100 * Math.abs(value) / range}%` }} />
              </div>
            </li>)}
          </ul>
        </figure>;
      }
      return <CardForm key={index} form={block} />;
    })}
    <details className="border-t border-border pt-2 text-sm">
      <summary className="cursor-pointer">View as text</summary>
      <pre className="my-2 whitespace-pre-wrap break-words font-sans">{chatDataCardText(card)}</pre>
    </details>
  </section>;
}
