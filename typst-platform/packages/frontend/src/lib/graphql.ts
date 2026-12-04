export interface GraphQLResponse<T = any> {
  data?: T | null;
  errors?: Array<{ message: string; code?: string; extensions?: { code?: string }; issues?: string[] }>;
}

/**
 * Shared GraphQL client helper for frontend views.
 */
export async function graphqlRequest<T = any>(
  operationName: string,
  query: string,
  variables?: Record<string, any>,
): Promise<GraphQLResponse<T>> {
  const response = await fetch('/v1/graphql', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      operationName,
      query,
      ...(variables !== undefined ? { variables } : {}),
    }),
  });
  return response.json();
}
