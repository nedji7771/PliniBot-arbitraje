#!/usr/bin/env python3

import argparse
import math
import random
import sys
from dataclasses import dataclass, field
from typing import List, Optional


@dataclass
class CityServices:
    healthcare_level: float = 0.5  # 0..1
    education_level: float = 0.5   # 0..1
    security_level: float = 0.5    # 0..1

    def monthly_cost(self, total_population: int) -> float:
        # Simple per-capita + base cost model
        base_cost = 5_000.0
        per_capita = (
            3.0 * self.healthcare_level
            + 2.5 * self.education_level
            + 2.0 * self.security_level
        ) * max(total_population, 0)
        return base_cost + per_capita


@dataclass
class District:
    name: str
    population: int
    housing_capacity: int
    employment_rate: float  # 0..1
    happiness: float  # 0..100
    pollution: float  # 0..100

    def grow_population(self, services: CityServices, rng: random.Random) -> None:
        # Base natural growth influenced by happiness and services
        happiness_factor = (self.happiness - 50.0) / 100.0  # -0.5..+0.5
        services_factor = (services.healthcare_level * 0.4 + services.education_level * 0.2)
        employment_factor = (self.employment_rate - 0.5) * 0.6
        growth_rate = 0.004 + happiness_factor * 0.01 + services_factor * 0.01 + employment_factor * 0.01
        growth_rate += rng.uniform(-0.003, 0.003)

        new_population = int(self.population * (1.0 + growth_rate))
        # Cap by housing capacity, allow slight overage before spillover
        cap = int(self.housing_capacity * 1.03)
        self.population = max(0, min(new_population, cap))

    def update_employment(self, city_tax_rate: float, rng: random.Random) -> None:
        # Employment worsens with higher taxes and higher pollution; improves with education
        tax_penalty = city_tax_rate * 0.25
        pollution_penalty = (self.pollution / 100.0) * 0.15
        random_noise = rng.uniform(-0.02, 0.02)
        target = 0.75 - tax_penalty - pollution_penalty + random_noise
        # First-order smoothing toward target
        self.employment_rate += (target - self.employment_rate) * 0.25
        self.employment_rate = max(0.0, min(1.0, self.employment_rate))

    def update_happiness(self, services: CityServices, rng: random.Random) -> None:
        service_boost = (
            services.healthcare_level * 25.0 + services.education_level * 15.0 + services.security_level * 10.0
        )
        employment_boost = (self.employment_rate - 0.5) * 60.0
        pollution_hit = -self.pollution * 0.3
        drift = rng.uniform(-1.5, 1.5)
        target = 50.0 + service_boost + employment_boost + pollution_hit + drift
        # Normalize target to reasonable bounds
        target = max(5.0, min(95.0, target))
        self.happiness += (target - self.happiness) * 0.2
        self.happiness = max(0.0, min(100.0, self.happiness))

    def update_pollution(self, rng: random.Random) -> None:
        # Pollution rises with population density and lowers with randomness representing mitigation
        density = 0.0 if self.housing_capacity == 0 else self.population / self.housing_capacity
        change = density * 3.0 + rng.uniform(-2.0, 1.0)
        self.pollution = max(0.0, min(100.0, self.pollution + change))

    def expand_housing(self, budget: float, rng: random.Random) -> float:
        # Invest in housing if overcrowded; returns cost spent
        if self.population < int(self.housing_capacity * 0.92):
            return 0.0
        # Decide expansion scale
        desired_extra = int(self.population * rng.uniform(0.02, 0.06))
        unit_cost = 120_000.0  # cost per housing unit for ~1 family
        capacity_gain = int(desired_extra * rng.uniform(2.5, 3.5))
        cost = capacity_gain * unit_cost / 100.0  # assume 1 unit ~= 100 capacity points
        if cost <= budget:
            self.housing_capacity += capacity_gain
            return cost
        return 0.0

    def gdp_monthly(self) -> float:
        # Very rough economic output estimate
        employed = int(self.population * self.employment_rate)
        productivity = max(0.2, 1.2 - (self.pollution / 200.0))
        return employed * 3_500.0 * productivity


@dataclass
class City:
    name: str
    districts: List[District]
    services: CityServices = field(default_factory=CityServices)
    tax_rate: float = 0.18  # 18%
    treasury: float = 1_000_000.0
    rng: random.Random = field(default_factory=random.Random)

    def total_population(self) -> int:
        return sum(d.population for d in self.districts)

    def average_happiness(self) -> float:
        if not self.districts:
            return 0.0
        return sum(d.happiness for d in self.districts) / len(self.districts)

    def average_employment(self) -> float:
        if not self.districts:
            return 0.0
        return sum(d.employment_rate for d in self.districts) / len(self.districts)

    def average_pollution(self) -> float:
        if not self.districts:
            return 0.0
        return sum(d.pollution for d in self.districts) / len(self.districts)

    def monthly_gdp(self) -> float:
        return sum(d.gdp_monthly() for d in self.districts)

    def collect_taxes(self) -> float:
        gdp = self.monthly_gdp()
        taxes = gdp * self.tax_rate
        self.treasury += taxes
        return taxes

    def pay_services(self) -> float:
        cost = self.services.monthly_cost(self.total_population())
        self.treasury -= cost
        return cost

    def invest_strategically(self) -> float:
        # Allocate small portion of surplus to education or healthcare depending on happiness
        spent = 0.0
        surplus = max(0.0, self.treasury - 800_000.0)
        if surplus <= 0.0:
            return 0.0
        budget = min(50_000.0, surplus * 0.1)

        if self.average_happiness() < 55.0 and self.services.healthcare_level < 0.9:
            delta = min(0.02, 1.0 - self.services.healthcare_level)
            cost = 25_000.0 * (delta / 0.02)
            if cost <= budget:
                self.services.healthcare_level += delta
                spent += cost
                budget -= cost

        if budget > 0 and self.average_employment() < 0.7 and self.services.education_level < 0.9:
            delta = min(0.02, 1.0 - self.services.education_level)
            cost = 25_000.0 * (delta / 0.02)
            if cost <= budget:
                self.services.education_level += delta
                spent += cost
                budget -= cost

        # District-level housing investments
        for district in self.districts:
            if budget <= 0:
                break
            spend_here = min(budget, 200_000.0)
            used = district.expand_housing(spend_here, self.rng)
            if used > 0:
                spent += used
                budget -= used

        self.treasury -= spent
        return spent

    def random_event(self) -> Optional[str]:
        roll = self.rng.random()
        if roll < 0.03:
            # Minor disaster reduces population and happiness in a random district
            d = self.rng.choice(self.districts)
            lost = int(d.population * self.rng.uniform(0.01, 0.04))
            d.population = max(0, d.population - lost)
            d.happiness = max(0.0, d.happiness - self.rng.uniform(2.0, 7.0))
            d.pollution = min(100.0, d.pollution + self.rng.uniform(1.0, 4.0))
            return f"Disaster in {d.name}: population -{lost:,}"
        if roll < 0.06:
            # Investment boom boosts employment and treasury
            boost = self.rng.uniform(0.02, 0.05)
            for d in self.districts:
                d.employment_rate = min(1.0, d.employment_rate + boost)
            windfall = self.rng.uniform(150_000.0, 400_000.0)
            self.treasury += windfall
            return f"Investment boom: employment +{boost*100:.1f}%, treasury +${windfall:,.0f}"
        if roll < 0.09:
            # Crime wave reduces happiness; countered by security spending
            hit = max(0.5, 3.5 - self.services.security_level * 2.0)
            for d in self.districts:
                d.happiness = max(0.0, d.happiness - self.rng.uniform(hit, hit + 1.5))
            return "Crime wave: city happiness down"
        if roll < 0.12:
            # Migration event increases population
            d = self.rng.choice(self.districts)
            newcomers = self.rng.randint(300, 2_500)
            d.population += newcomers
            return f"Migration: {newcomers:,} newcomers to {d.name}"
        return None

    def step(self) -> dict:
        # Update districts
        for d in self.districts:
            d.grow_population(self.services, self.rng)
            d.update_employment(self.tax_rate, self.rng)
            d.update_happiness(self.services, self.rng)
            d.update_pollution(self.rng)

        taxes = self.collect_taxes()
        services_cost = self.pay_services()
        invested = self.invest_strategically()
        ev = self.random_event()

        # Prevent negative treasury spirals: auto-adjust tax a bit
        if self.treasury < 200_000.0:
            self.tax_rate = min(0.30, self.tax_rate + 0.005)
        elif self.treasury > 1_800_000.0:
            self.tax_rate = max(0.10, self.tax_rate - 0.003)

        return {
            "taxes": taxes,
            "services_cost": services_cost,
            "invested": invested,
            "event": ev,
        }


def format_money(amount: float) -> str:
    sign = "-" if amount < 0 else ""
    value = abs(amount)
    if value >= 1_000_000_000:
        return f"{sign}{value/1_000_000_000:.2f}B"
    if value >= 1_000_000:
        return f"{sign}{value/1_000_000:.2f}M"
    if value >= 1_000:
        return f"{sign}{value/1_000:.2f}k"
    return f"{sign}{value:.0f}"


def print_city_snapshot(city: City, month: int) -> None:
    total_pop = city.total_population()
    print(
        f"Month {month:>3} | Pop {total_pop:>8,} | Happy {city.average_happiness():5.1f} | "
        f"Employ {city.average_employment()*100:5.1f}% | Pol {city.average_pollution():5.1f} | "
        f"Tax {city.tax_rate*100:4.1f}% | Treasury ${city.treasury:,.0f}"
    )


def print_district_table(city: City) -> None:
    header = (
        "District".ljust(14)
        + "Pop".rjust(10)
        + "  Empl%"
        + "  Happy"
        + "  Poll"
        + "  Housing"
    )
    print(header)
    print("-" * len(header))
    for d in city.districts:
        print(
            f"{d.name.ljust(14)}{d.population:>10,}  {d.employment_rate*100:6.1f}  "
            f"{d.happiness:6.1f}  {d.pollution:5.1f}  {d.housing_capacity:>8,}"
        )


def build_default_city(rng: random.Random) -> City:
    districts = [
        District(name="Downtown", population=85_000, housing_capacity=95_000, employment_rate=0.82, happiness=62.0, pollution=35.0),
        District(name="Riverside", population=60_000, housing_capacity=70_000, employment_rate=0.76, happiness=68.0, pollution=20.0),
        District(name="Industrial", population=45_000, housing_capacity=55_000, employment_rate=0.79, happiness=52.0, pollution=58.0),
        District(name="Suburbia", population=75_000, housing_capacity=92_000, employment_rate=0.73, happiness=72.0, pollution=15.0),
    ]
    services = CityServices(healthcare_level=0.55, education_level=0.58, security_level=0.52)
    return City(name="Simopolis", districts=districts, services=services, tax_rate=0.18, treasury=1_000_000.0, rng=rng)


def run_simulation(ticks: int, seed: Optional[int], verbose: bool) -> None:
    rng = random.Random(seed)
    city = build_default_city(rng)

    print(f"Starting city: {city.name}")
    print_city_snapshot(city, 0)
    print_district_table(city)

    for month in range(1, ticks + 1):
        result = city.step()
        if verbose:
            ev = result.get("event")
            detail = (
                f" taxes={format_money(result['taxes'])}"
                f" services=-{format_money(result['services_cost'])}"
                f" invested=-{format_money(result['invested'])}"
            )
            if ev:
                detail += f" | event: {ev}"
            print(detail)
        if month % 3 == 0 or month == ticks:
            print_city_snapshot(city, month)

    print("\nFinal districts:")
    print_district_table(city)


def parse_args(argv: List[str]) -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="Simple city simulator")
    parser.add_argument("--ticks", type=int, default=24, help="Number of months to simulate")
    parser.add_argument("--seed", type=int, default=None, help="Random seed for reproducibility")
    parser.add_argument("--verbose", action="store_true", help="Print detailed monthly finances and events")
    return parser.parse_args(argv)


def main(argv: Optional[List[str]] = None) -> int:
    args = parse_args(argv if argv is not None else sys.argv[1:])
    run_simulation(ticks=args.ticks, seed=args.seed, verbose=args.verbose)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())