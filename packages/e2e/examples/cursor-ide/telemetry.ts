/** Compute the expected line locally so an echo of the prompt can never pass. */
export function challenge(id: string): { prompt: string; answer: string } {
  if (!/^[0-9A-F]{8}$/.test(id)) throw new Error("Expected eight uppercase hex digits.");

  const first = 40;
  const last = 45;
  const packets = [
    [42, 14, "OK"],
    [40, 10 + Number.parseInt(id.slice(-1), 16), "OK"],
    [41, 87, "BAD"],
    [42, 99, "OK"],
    [44, 18, "OK"],
    [41, 16, "OK"],
    [45, 7, "BAD"],
  ] as const;

  const readings = new Map<number, number>();
  let duplicates = 0;
  for (const [sequence, value, status] of packets) {
    if (status === "BAD") continue;
    if (readings.has(sequence)) duplicates++;
    else readings.set(sequence, value);
  }
  const missing: number[] = [];
  for (let sequence = first; sequence <= last; sequence++) {
    if (!readings.has(sequence)) missing.push(sequence);
  }
  const sum = [...readings.values()].reduce((total, value) => total + value, 0);
  const prompt = [
    "Synthetic telemetry QA. Use only this message. No tools, files, network or changes.",
    `Expect IDs ${first} through ${last} inclusive. Read these ID/value/status packets in arrival order.`,
    packets.map((packet) => packet.join("/")).join(" "),
    "Discard BAD first. Keep the first OK per ID and count later OK packets as duplicates.",
    "Count and sum kept values. List missing IDs in ascending order with commas and no spaces.",
    "Replace COUNT, IDS, EXTRAS and TOTAL with numbers. Reply in exactly this one-line plain text format.",
    `Run ${id} kept COUNT missing IDS duplicates EXTRAS sum TOTAL`,
  ].join(" ");
  const answer = `Run ${id} kept ${readings.size} missing ${missing.join(",")} duplicates ${duplicates} sum ${sum}`;
  return { prompt, answer };
}

export const projectName = (id: string) => "Relay Signal Lab " + id;
