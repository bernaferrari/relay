// The IDE tests, the imported project and the offline report share this map.
// Use route keys in code and keep account-specific values out of public labels.
import map from "./relay.map.json" with { type: "json" };

export const routes = map.routes;
export type Route = keyof typeof routes;

// JSON imports preserve object keys but widen the strings inside arrays.
// Validate references even when the tests run outside Relay's project importer.
function checkSteps(input: typeof map.journeys): asserts input is {
  [Name in keyof typeof map.journeys]: Omit<(typeof map.journeys)[Name], "steps"> & {
    steps: Route[];
  };
} {
  for (const journey of Object.values(input)) {
    for (const step of journey.steps) {
      if (!Object.hasOwn(routes, step)) throw new Error("Unknown route in relay.map.json");
    }
  }
}

checkSteps(map.journeys);
export const journeys = map.journeys;
