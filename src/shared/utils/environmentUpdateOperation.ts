import type { EnvironmentUpdateOperation } from '../schemas/environment-update'

export function isReadOnlyUpdateOperation(operation: EnvironmentUpdateOperation): boolean {
  return operation.changes.length === 0 &&
    [operation.download, operation.candidate, operation.activation].every(stage => stage.status === 'not-applicable')
}
