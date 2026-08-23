import { describe, expect, test } from "bun:test"
import { cache, cacheRate, resetDb } from "../src/service/sessions-db"

describe("sessions-db cache", () => {
  test("computes cache reads as a share of input plus reads", () => {
    expect(cacheRate(20, 80)).toBe(0.8)
  })

  test("returns null when cache rate has no input or cache reads", () => {
    expect(cacheRate(0, 0)).toBeNull()
  })

  test("returns null for an unknown session", () => {
    resetDb()
    expect(cache("missing")).toBeNull()
  })
})
