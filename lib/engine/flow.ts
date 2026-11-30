/**
 * Min-cost flow by successive shortest paths (Bellman–Ford), integer capacities.
 *
 * `solve` keeps pushing flow along the cheapest source→sink path while that
 * path's cost is negative, so with negative "reward" costs it returns the flow
 * of minimum total cost (which is also maximum reward). Edges are explored in
 * insertion order and ties are broken by node index, so the result is the same
 * on every run.
 */
export interface FlowEdge {
  to: number;
  cap: number;
  cost: number;
  flow: number;
  /** index of the reverse edge in graph[to] */
  rev: number;
}

export class FlowGraph {
  readonly adj: FlowEdge[][] = [];

  addNode(): number {
    this.adj.push([]);
    return this.adj.length - 1;
  }

  /** Adds an edge and returns a handle [from, index] for reading its flow later. */
  addEdge(from: number, to: number, cap: number, cost: number): [number, number] {
    const a: FlowEdge = { to, cap, cost, flow: 0, rev: this.adj[to].length };
    const b: FlowEdge = { to: from, cap: 0, cost: -cost, flow: 0, rev: this.adj[from].length };
    this.adj[from].push(a);
    this.adj[to].push(b);
    return [from, this.adj[from].length - 1];
  }

  flowOn([from, i]: [number, number]): number {
    return this.adj[from][i].flow;
  }

  /** Min-cost flow; stops when no negative-cost augmenting path remains (or `maxFlow` is reached). */
  solve(source: number, sink: number, maxFlow = Infinity): { flow: number; cost: number } {
    let flow = 0;
    let cost = 0;
    const n = this.adj.length;
    while (flow < maxFlow) {
      const dist = new Array<number>(n).fill(Infinity);
      const prevNode = new Array<number>(n).fill(-1);
      const prevEdge = new Array<number>(n).fill(-1);
      const inQueue = new Array<boolean>(n).fill(false);
      dist[source] = 0;
      const queue: number[] = [source];
      inQueue[source] = true;
      while (queue.length) {
        const u = queue.shift()!;
        inQueue[u] = false;
        const edges = this.adj[u];
        for (let i = 0; i < edges.length; i++) {
          const e = edges[i];
          if (e.cap - e.flow <= 0) continue;
          const nd = dist[u] + e.cost;
          if (nd < dist[e.to] - 1e-9) {
            dist[e.to] = nd;
            prevNode[e.to] = u;
            prevEdge[e.to] = i;
            if (!inQueue[e.to]) {
              queue.push(e.to);
              inQueue[e.to] = true;
            }
          }
        }
      }
      if (dist[sink] === Infinity || dist[sink] >= 0) break;
      let push = maxFlow - flow;
      for (let v = sink; v !== source; v = prevNode[v]) {
        const e = this.adj[prevNode[v]][prevEdge[v]];
        push = Math.min(push, e.cap - e.flow);
      }
      for (let v = sink; v !== source; v = prevNode[v]) {
        const e = this.adj[prevNode[v]][prevEdge[v]];
        e.flow += push;
        this.adj[v][e.rev].flow -= push;
      }
      flow += push;
      cost += push * dist[sink];
    }
    return { flow, cost };
  }
}
