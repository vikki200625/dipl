"use client";

import { clsx } from "clsx";
import { FormInput, FormSelect } from "@/components/ui/form-field";
import { inr } from "@/lib/format";
import { HOME_STATE, INDIAN_STATES, gstBreakdown, normaliseGstin } from "@/lib/gst";

function Row({ label, value, strong }: { label: string; value: string; strong?: boolean }) {
  return (
    <div className={clsx("flex items-baseline justify-between gap-4 py-2", strong && "py-3")}>
      <span className={clsx("text-[13px]", strong ? "font-semibold text-ink-900" : "text-ink-600")}>{label}</span>
      <span
        className={clsx(
          "tnum",
          strong ? "font-serif text-[20px] leading-none text-ink-900" : "text-[13.5px] font-medium text-ink-900"
        )}
      >
        {value}
      </span>
    </div>
  );
}

/**
 * GST on the project's contract value. The place of supply decides the split:
 * inside the supplier's state (Maharashtra) → CGST + SGST at half the rate each,
 * anywhere else → IGST at the full rate. The tax is always 18% in total.
 */
export function ProjectGst({
  taxable,
  placeOfSupply,
  onPlaceOfSupplyChange,
  gstin,
  onGstinChange,
}: {
  taxable: number;
  placeOfSupply: string;
  onPlaceOfSupplyChange: (value: string) => void;
  gstin: string;
  onGstinChange: (value: string) => void;
}) {
  const b = gstBreakdown(taxable, placeOfSupply);
  const current = placeOfSupply || HOME_STATE;
  const states = INDIAN_STATES.includes(current) ? INDIAN_STATES : [current, ...INDIAN_STATES];

  return (
    <div>
      <div className="flex flex-wrap items-end justify-between gap-3 mb-1.5">
        <div>
          <div className="label">GST</div>
          <p className="text-[12px] text-ink-500 mt-0.5">
            {b.intraState
              ? `Supply within ${HOME_STATE} — split into CGST and SGST.`
              : `Supply outside ${HOME_STATE} — charged as IGST.`}
          </p>
        </div>
        <span className={clsx("chip", b.intraState ? "bg-pos/10 text-pos" : "bg-brand-50 text-brand-700 ring-1 ring-brand-100")}>
          {b.intraState ? `CGST ${b.rate / 2}% + SGST ${b.rate / 2}%` : `IGST ${b.rate}%`}
        </span>
      </div>

      <div className="border border-paper-200 bg-paper-50/60">
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 border-b border-paper-200 p-4">
          <FormSelect
            label="Place of supply"
            value={current}
            onChange={(e) => onPlaceOfSupplyChange(e.target.value)}
          >
            {states.map((s) => (
              <option key={s} value={s}>
                {s}
              </option>
            ))}
          </FormSelect>
          <div>
            <div className="label mb-1.5">GST rate</div>
            <div className="field flex items-center justify-between text-ink-600 select-none">
              <span className="tnum">{b.rate}%</span>
              <span className="text-[11px] text-ink-400">added to the contract value</span>
            </div>
          </div>
          <FormInput
            label="Customer GSTIN"
            value={gstin}
            onChange={(e) => onGstinChange(normaliseGstin(e.target.value))}
            placeholder="27AABCU9603R1ZN"
            maxLength={15}
            autoComplete="off"
            className="sm:col-span-2"
          />
          <p className="-mt-2 text-[12px] text-ink-400 sm:col-span-2">
            15-character GST number of the customer — printed on this project&apos;s tax documents. Leave blank if not registered.
          </p>
        </div>

        <div className="px-4 py-1">
          <Row label="Taxable value (contract)" value={inr(b.taxable)} />
          <div className="h-px bg-paper-200" />
          {b.intraState ? (
            <>
              <Row label={`CGST @ ${b.rate / 2}%`} value={inr(b.cgst)} />
              <Row label={`SGST @ ${b.rate / 2}%`} value={inr(b.sgst)} />
            </>
          ) : (
            <Row label={`IGST @ ${b.rate}%`} value={inr(b.igst)} />
          )}
          <div className="h-px bg-paper-200" />
          <Row label="Total including GST" value={inr(b.total)} strong />
        </div>
      </div>
      <p className="mt-1.5 text-[12px] text-ink-400">GST amounts are rounded to the nearest rupee.</p>
    </div>
  );
}
