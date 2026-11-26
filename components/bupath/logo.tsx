/* Avenue: eight buildings along Comm Ave, one per semester. The red tower with the spire is graduation. */
const H = [6, 11, 8, 15, 11, 18, 15, 28];
const W = [5, 6, 5, 6, 5, 6, 6, 8];
const P = [[4, 56], [24, 56], [36, 42], [60, 36]];
const at = (t: number) => {
  const u = 1 - t, b = [u * u * u, 3 * u * u * t, 3 * u * t * t, t * t * t];
  return [0, 1].map((d) => b.reduce((a, k, i) => a + k * P[i][d], 0));
};

export function AvenueMark({ className = "mark", animate = true }: { className?: string; animate?: boolean }) {
  return (
    <svg className={className} viewBox="0 2 64 58" aria-hidden="true" data-static={animate ? undefined : ""}>
      <path className="trk" d="M4 56 C24 56 36 42 60 36" />
      {H.map((h, i) => {
        const [qx, qy] = at(i / 7), w = W[i], x = qx - w / 2, y = qy - h, last = i === 7;
        const body = last
          ? `M${x} ${qy}V${y + 5}L${x + w / 2} ${y - 4}L${x + w} ${y + 5}V${qy}Z`
          : `M${x} ${qy}V${y}H${x + w}V${qy}Z`;
        const wins: number[] = [];
        if (h >= 12) for (let wy = y + (last ? 8 : 3); wy < qy - 3; wy += 4) wins.push(wy);
        return (
          <g key={i} className={`bld${last ? " end" : ""}`} style={{ ["--k" as string]: i, animation: animate ? undefined : "none" }}>
            <path d={body} />
            {wins.map((wy) => <rect key={wy} className="win" x={x + w / 2 - 1} y={wy} width={2} height={2} />)}
          </g>
        );
      })}
    </svg>
  );
}
