// Per-request reservation accounting. Reserve before awaiting D1 so concurrent
// reads cannot collectively exceed the byte, row, or query ceilings.
export class GateReadBudget {
  private bytes: number;
  private rows: number;
  private queries: number;
  constructor(limits: { bytes: number; rows: number; queries: number }) {
    this.bytes=limits.bytes; this.rows=limits.rows; this.queries=limits.queries;
  }
  reserve(maxBytes: number, maxRows: number) {
    if (this.queries<1 || this.rows<maxRows || this.bytes<1) throw new Error("Gate request budget exhausted.");
    const bytes=Math.min(maxBytes,this.bytes);
    this.bytes-=bytes;this.rows-=maxRows;this.queries--;
    let settled=false;
    return { bytes, rows:maxRows, settle:(usedBytes:number,usedRows:number)=>{
      if(settled || !Number.isSafeInteger(usedBytes)||usedBytes<0||usedBytes>bytes
        || !Number.isSafeInteger(usedRows)||usedRows<0||usedRows>maxRows) throw new Error("Invalid gate budget accounting.");
      settled=true;this.bytes+=bytes-usedBytes;this.rows+=maxRows-usedRows;
    }};
  }
  // Conservative fixed bound for a small exact identity/status lookup.
  charge(bytes: number, rows: number) {
    if(this.bytes<bytes)throw new Error("Gate request budget exhausted.");
    this.reserve(bytes,rows).settle(bytes,rows);
  }
}
export const SINGLE_GATE_BUDGET={bytes:2_560_000,rows:80,queries:8};
export const BULK_GATE_BUDGET={bytes:6_000_000,rows:1200,queries:500};
