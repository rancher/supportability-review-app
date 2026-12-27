// The conditions of a management.cattle.io.node

export function nodeConditions(node: any): any[] {
  return node.status?.internalNodeStatus?.conditions || node.status?.conditions || [];
}

export function isNodeReady(node: any): boolean {
  return nodeConditions(node).some((c: any) => c.type === 'Ready' && c.status === 'True');
}
