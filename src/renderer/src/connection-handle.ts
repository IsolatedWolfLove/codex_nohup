// A workspace ID can outlive many SSH logins. Native requests made from an
// existing page must address the login which supplied its data.
export function connectionHandle(id: string, instanceId?: string) {
  return instanceId ? id + ':' + instanceId : id;
}
