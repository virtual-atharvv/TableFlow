import net from 'node:net';

export interface KitchenPrintTicketItem {
  readonly name: string;
  readonly qty: number;
  readonly course: number;
  readonly notes: string | null;
}

export interface KitchenPrintTicket {
  readonly orderId: string;
  readonly orderNumber: string;
  readonly stationId: string;
  readonly stationName: string;
  readonly tableLabel: string;
  readonly items: readonly KitchenPrintTicketItem[];
  readonly printedAt: Date;
}

export interface PrinterAdapter {
  readonly kind: string;
  printTicket(ticket: KitchenPrintTicket): Promise<void>;
}

const ESC = '\x1b';
const GS = '\x1d';

/**
 * Formats a kitchen ticket as standard ESC/POS command bytes suitable for
 * thermal receipt/kitchen printers (`ESC @` init, bold header, lines, `GS V` cut).
 */
export function formatEscPosTicket(ticket: KitchenPrintTicket): Buffer {
  const lines: string[] = [
    `${ESC}@`,
    `${ESC}E\x01`,
    `TABLEFLOW KITCHEN (${ticket.stationName.toUpperCase()})`,
    `TABLE: ${ticket.tableLabel}  ORDER: ${ticket.orderNumber}`,
    `${ESC}E\x00`,
    `TIME: ${ticket.printedAt.toISOString()}`,
    '--------------------------------',
  ];

  for (const item of ticket.items) {
    lines.push(`${item.qty}x [C${item.course}] ${item.name}`);
    if (item.notes !== null && item.notes.trim().length > 0) {
      lines.push(`   NOTE: ${item.notes.trim()}`);
    }
  }

  lines.push('--------------------------------\n\n\n');
  lines.push(`${GS}V\x00`);
  return Buffer.from(lines.join('\n'), 'utf8');
}

export class NoopPrinterAdapter implements PrinterAdapter {
  readonly kind = 'noop';

  async printTicket(_ticket: KitchenPrintTicket): Promise<void> {
    // Intentionally a no-op when station has no physical printer configured.
  }
}

export class InMemoryPrinterAdapter implements PrinterAdapter {
  readonly kind = 'memory';
  readonly printed: Array<{ ticket: KitchenPrintTicket; payload: Buffer }> = [];

  async printTicket(ticket: KitchenPrintTicket): Promise<void> {
    this.printed.push({ ticket, payload: formatEscPosTicket(ticket) });
  }
}

export class EscPosNetworkPrinterAdapter implements PrinterAdapter {
  readonly kind = 'escpos-tcp';

  constructor(
    private readonly host: string,
    private readonly port = 9100,
    private readonly timeoutMs = 2000,
  ) {}

  async printTicket(ticket: KitchenPrintTicket): Promise<void> {
    const payload = formatEscPosTicket(ticket);
    await new Promise<void>((resolve, reject) => {
      const socket = net.createConnection({ host: this.host, port: this.port, timeout: this.timeoutMs }, () => {
        socket.end(payload);
      });
      socket.once('close', (hadError) => {
        if (!hadError) {
          resolve();
        }
      });
      socket.once('timeout', () => {
        socket.destroy(new Error(`ESC/POS printer timeout after ${this.timeoutMs}ms`));
      });
      socket.once('error', (err) => {
        reject(err);
      });
    });
  }
}

export function createStationPrinterAdapter(
  printTarget: string | null | undefined,
  override?: PrinterAdapter,
): PrinterAdapter {
  if (override !== undefined) {
    return override;
  }
  if (printTarget === null || printTarget === undefined || printTarget.trim().length === 0) {
    return new NoopPrinterAdapter();
  }
  const normalized = printTarget.trim().replace(/^tcp:\/\//i, '');
  const colonIdx = normalized.lastIndexOf(':');
  const host = colonIdx > 0 ? normalized.slice(0, colonIdx) : normalized;
  const port = colonIdx > 0 ? Number.parseInt(normalized.slice(colonIdx + 1), 10) : 9100;
  if (host.length === 0 || !Number.isInteger(port) || port <= 0 || port > 65535) {
    return new NoopPrinterAdapter();
  }
  return new EscPosNetworkPrinterAdapter(host, port);
}
