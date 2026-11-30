import { describe, expect, it } from "vitest";
import {
  assertConnectedToTestDatabase,
  assertTestDatabaseUrl,
  databaseIdentity,
} from "../../prisma/db-target-guard";

// Synthetic URLs only. They do not point to real servers.
const neonDev = "ep-dev-111.eu-central-1.aws.neon.tech";
const neonDevPooler = "ep-dev-111-pooler.eu-central-1.aws.neon.tech";
const neonTest = "ep-test-222.eu-central-1.aws.neon.tech";
const testUrl = `postgresql://devws_test_owner:testpw@${neonTest}/devws_test?sslmode=require`;
const devUrl = `postgresql://neondb_owner:devpw@${neonDevPooler}/devws_dev?sslmode=require`;
const devDirectUrl = `postgresql://neondb_owner:devpw@${neonDev}/devws_dev?sslmode=require`;

const devTestDb = `postgresql://neondb_owner:devpw@${neonDev}/devws_test`;
const DEV_DB = /must not point to the development database/;
const QUERY =
  /must not set host, hostaddr, port, user, password, dbname, database, a Neon endpoint or a Neon project/;
const INVALID = /is not a valid PostgreSQL URL/;
const SAME_USER = /must use a different database user/;

describe("assertTestDatabaseUrl", () => {
  it("accepts a database whose name ends with _test", () => {
    expect(assertTestDatabaseUrl(testUrl, [devUrl, devDirectUrl])).toBe(testUrl);
  });

  it("rejects a missing URL", () => {
    expect(() => assertTestDatabaseUrl(undefined)).toThrow(/TEST_DATABASE_URL is not set/);
  });

  it("rejects a database without the _test suffix", () => {
    expect(() => assertTestDatabaseUrl(devUrl)).toThrow(/ends with "_test"/);
  });

  it("rejects a database name that only contains test", () => {
    expect(() => assertTestDatabaseUrl("postgres://u:p@localhost/test_main")).toThrow();
  });

  it("rejects a trailing slash after the database name", () => {
    expect(() => assertTestDatabaseUrl("postgres://u:p@localhost/devws_test/")).toThrow(INVALID);
  });

  describe("rejects a database path that is not exactly one segment", () => {
    // The driver uses only the first segment. These URLs connect to devws_dev.
    const paths = ["/devws_dev/x_test", "/devws_dev//x_test", "/devws_dev/..%2Fx_test"];
    it.each(paths)("TEST_DATABASE_URL path %s", (path) => {
      expect(() =>
        assertTestDatabaseUrl(`postgresql://devws_test_owner:pw@${neonDev}${path}`, [devDirectUrl]),
      ).toThrow(INVALID);
    });

    it.each(["", "/", "/%2Fx_test", "/devws%2Fx_test"])("path %j", (path) => {
      expect(() => assertTestDatabaseUrl(`postgresql://t:pw@${neonTest}${path}`)).toThrow(INVALID);
    });

    it("in DATABASE_URL or DIRECT_URL", () => {
      expect(() =>
        assertTestDatabaseUrl(testUrl, [`postgresql://neondb_owner:devpw@${neonDev}/devws_dev/x`]),
      ).toThrow(INVALID);
    });
  });

  it("rejects a test URL without a user name", () => {
    expect(() =>
      assertTestDatabaseUrl(`postgresql://${neonTest}/devws_test`, [devDirectUrl]),
    ).toThrow(/must contain a user name/);
    expect(() =>
      assertTestDatabaseUrl(`postgresql://:pw@${neonTest}/devws_test`, [devDirectUrl]),
    ).toThrow(/must contain a user name/);
  });

  it("rejects a URL without a host", () => {
    // The URL parser rejects credentials without a host.
    expect(() => assertTestDatabaseUrl("postgresql://t:pw@/devws_test")).toThrow(INVALID);
    expect(() => assertTestDatabaseUrl("postgresql:///devws_test")).toThrow(/must contain a host/);
    expect(() => assertTestDatabaseUrl(testUrl, ["postgresql:///devws_dev"])).toThrow(
      /must contain a host/,
    );
  });

  it("rejects a Neon endpoint in the password", () => {
    const message = /must not select a Neon endpoint in the password/;
    expect(() =>
      assertTestDatabaseUrl(`postgresql://t:endpoint%3Dep-dev-111%3Bpw@${neonTest}/devws_test`),
    ).toThrow(message);
    expect(() =>
      assertTestDatabaseUrl(`postgresql://t:ENDPOINT=ep-dev-111;pw@${neonTest}/devws_test`),
    ).toThrow(message);
  });

  it("allows a password that only contains the word endpoint", () => {
    const url = `postgresql://t:my-endpoint%3Dpw@${neonTest}/devws_test`;
    expect(assertTestDatabaseUrl(url, [devDirectUrl])).toBe(url);
  });

  it("rejects [::1] and [::1]:5432 as the same database (IPv6 brackets)", () => {
    expect(() =>
      assertTestDatabaseUrl("postgresql://t:p@[::1]/devws_test", [
        "postgresql://d:p@[::1]:5432/devws_test",
      ]),
    ).toThrow(DEV_DB);
  });

  it("rejects a test URL that is the same database as DATABASE_URL or DIRECT_URL", () => {
    const sameDb = "postgres://other:pw@localhost:5432/devws_test";
    expect(() =>
      assertTestDatabaseUrl("postgres://u:p@localhost/devws_test", [undefined, sameDb]),
    ).toThrow(DEV_DB);
  });

  describe("rejects aliases of the development database", () => {
    const cases: [string, string, string][] = [
      ["percent-encoded underscore", `postgres://t:p@${neonDev}/devws%5Ftest`, devTestDb],
      ["percent-encoded letter", `postgres://t:p@${neonDev}/devws_%74est`, devTestDb],
      [
        "encoded development URL, plain test URL",
        `postgres://t:p@${neonDev}/devws_test`,
        `postgresql://neondb_owner:devpw@${neonDev}/devws%5Ftest`,
      ],
      [
        "Neon pooled test host, direct development host",
        `postgres://t:p@${neonDevPooler}/devws_test`,
        devTestDb,
      ],
      [
        "Neon direct test host, pooled development host",
        `postgres://t:p@${neonDev}/devws_test`,
        `postgresql://neondb_owner:devpw@${neonDevPooler}/devws_test`,
      ],
      [
        "upper-case host",
        `postgres://t:p@EP-DEV-111.EU-Central-1.AWS.Neon.Tech/devws_test`,
        devTestDb,
      ],
      ["trailing dot in host", `postgres://t:p@${neonDev}./devws_test`, devTestDb],
      ["explicit default port", `postgres://t:p@${neonDev}:5432/devws_test`, devTestDb],
    ];
    it.each(cases)("%s", (_name, test, dev) => {
      expect(() => assertTestDatabaseUrl(test, [dev])).toThrow(DEV_DB);
    });
  });

  it("does not remove -pooler from hosts outside neon.tech", () => {
    expect(databaseIdentity("postgres://u@db-pooler.example.com/x_test").host).toBe(
      "db-pooler.example.com",
    );
  });

  describe("rejects query parameters that change the connection target", () => {
    const cases: [string, string][] = [
      ["host", `postgres://t:p@other.example.com/devws_test?host=${neonDev}`],
      ["upper-case HOST", `postgres://t:p@other.example.com/devws_test?HOST=${neonDev}`],
      ["hostaddr", "postgres://t:p@other.example.com/devws_test?hostaddr=10.0.0.1"],
      ["port", "postgres://t:p@other.example.com/devws_test?port=6543"],
      ["user", "postgres://t:p@other.example.com/devws_test?user=neondb_owner"],
      ["dbname", "postgres://t:p@other.example.com/devws_test?dbname=devws_dev"],
      ["password", "postgres://t:p@other.example.com/devws_test?password=endpoint%3Dep-dev-111"],
      [
        "Neon project option",
        "postgres://t:p@other.example.com/devws_test?options=project%3Dother",
      ],
      [
        "Neon project option with spaces in upper case",
        "postgres://t:p@other.example.com/devws_test?options=PROJECT%20%3D%20other",
      ],
      [
        "Neon endpoint option",
        "postgres://t:p@other.example.com/devws_test?options=endpoint%3Dep-dev-111",
      ],
      [
        "Neon endpoint option in upper case",
        "postgres://t:p@other.example.com/devws_test?sslmode=require&options=ENDPOINT%3Dep-dev-111",
      ],
    ];
    it.each(cases)("%s in TEST_DATABASE_URL", (_name, test) => {
      expect(() => assertTestDatabaseUrl(test, [devUrl])).toThrow(QUERY);
    });

    it("in DATABASE_URL or DIRECT_URL", () => {
      expect(() => assertTestDatabaseUrl(testUrl, [`${devDirectUrl}&host=${neonTest}`])).toThrow(
        QUERY,
      );
    });
  });

  it("allows options without an endpoint", () => {
    const url = "postgres://t:p@localhost/devws_test?options=-c%20search_path%3Dpublic";
    expect(assertTestDatabaseUrl(url)).toBe(url);
  });

  it("rejects a URL that cannot be parsed", () => {
    expect(() => assertTestDatabaseUrl("not a url")).toThrow(INVALID);
    expect(() => assertTestDatabaseUrl(testUrl, ["::bad::"])).toThrow(INVALID);
  });

  it("rejects a protocol that is not PostgreSQL", () => {
    expect(() => assertTestDatabaseUrl("mysql://u:p@localhost/devws_test")).toThrow(INVALID);
  });

  it("rejects the same user name as the development URL", () => {
    const sameUser = `postgresql://neondb_owner:other@${neonTest}/devws_test`;
    expect(() => assertTestDatabaseUrl(sameUser, [devUrl])).toThrow(SAME_USER);
    const encodedSameUser = `postgresql://neondb%5Fowner:other@${neonTest}/devws_test`;
    expect(() => assertTestDatabaseUrl(encodedSameUser, [devUrl])).toThrow(SAME_USER);
  });

  it("skips the user check when the development URL has no user name", () => {
    expect(assertTestDatabaseUrl(testUrl, [`postgresql://${neonDev}/devws_dev`])).toBe(testUrl);
  });

  describe("accepts separate databases", () => {
    it("Neon test branch and development branch (direct and pooled)", () => {
      const pooledTest = `postgresql://devws_test_owner:testpw@ep-test-222-pooler.eu-central-1.aws.neon.tech/devws_test?sslmode=require`;
      expect(assertTestDatabaseUrl(pooledTest, [devUrl, devDirectUrl])).toBe(pooledTest);
    });

    it("local CI PostgreSQL", () => {
      const ci = "postgresql://devws:devws@localhost:5432/devws_test";
      expect(assertTestDatabaseUrl(ci, ["postgresql://other:pw@localhost:5432/devws_dev"])).toBe(
        ci,
      );
    });

    it("allowed query parameters", () => {
      const url = `postgresql://devws_test_owner:testpw@${neonTest}/devws_test?sslmode=verify-full&channel_binding=require`;
      expect(assertTestDatabaseUrl(url, [devUrl, devDirectUrl])).toBe(url);
    });

    it("different user names on the same server", () => {
      const url = "postgresql://test_user:pw@localhost/devws_test";
      expect(assertTestDatabaseUrl(url, ["postgresql://dev_user:pw@localhost/devws_dev"])).toBe(
        url,
      );
    });
  });

  it("does not put secret parts of a URL into error messages", () => {
    const secrets = ["secretuser", "secretpass", "secret-host.example.com", "devws_dev"];
    const inputs: [string | undefined, string[]][] = [
      ["postgres://secretuser:secretpass@secret-host.example.com/devws_dev", []],
      ["postgres://secretuser:secretpass@secret-host.example.com/x_test?host=devws_dev", []],
      ["mysql://secretuser:secretpass@secret-host.example.com/x_test", []],
      ["postgres://secretuser:secretpass@secret-host.example.com:bad/x_test", []],
      [
        "postgres://secretuser:secretpass@secret-host.example.com/x_test",
        ["postgres://secretuser:secretpass@secret-host.example.com/x_test"],
      ],
      [
        "postgres://secretuser:secretpass@secret-host.example.com/x_test",
        ["postgres://secretuser:secretpass@other.example.com/devws_dev"],
      ],
      [
        "postgres://u:p@localhost/x_test",
        ["postgres://secretuser:secretpass@secret-host.example.com/devws_dev?port=1"],
      ],
    ];
    for (const [test, others] of inputs) {
      let error: unknown;
      try {
        assertTestDatabaseUrl(test, others);
      } catch (caught) {
        error = caught;
      }
      expect(error).toBeInstanceOf(Error);
      const text = `${(error as Error).message} ${String((error as Error).cause ?? "")}`;
      for (const secret of secrets) {
        expect(text).not.toContain(secret);
      }
    }
  });
});

describe("assertConnectedToTestDatabase", () => {
  it("accepts a test database", () => {
    expect(() => assertConnectedToTestDatabase("devws_test")).not.toThrow();
  });

  it("rejects any other database", () => {
    expect(() => assertConnectedToTestDatabase("devws_dev")).toThrow(/Tests stopped/);
  });
});
