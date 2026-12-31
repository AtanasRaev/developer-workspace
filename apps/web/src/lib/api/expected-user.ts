export const EXPECTED_USER_ID_HEADER = "x-expected-user-id";

export function jsonHeaders(expectedUserId?: string) {
  return {
    "Content-Type": "application/json",
    ...(expectedUserId === undefined ? {} : { [EXPECTED_USER_ID_HEADER]: expectedUserId }),
  };
}
