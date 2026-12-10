"""Builds places.json, the city and region list Start a trip uses to fill in Where to and the country (JY 10 Dec 2026:
"Can we not create a database of cities and countries?"). Source: GeoNames (https://www.geonames.org/, CC BY 4.0),
files from https://download.geonames.org/export/dump/: cities15000.txt (cities over 15,000 people, from
cities15000.zip), admin1CodesASCII.txt (states, provinces, prefectures) and countryInfo.txt.

Run (after downloading the three files into one folder, see README "Any place"):
    python3 -I tools/build_places.py <folder> places.json

Output, compact JSON:
    {"src": credit, "tz": [time zones], "c": {"JP": ["Japan", "JPY", tz index]},
     "p": [[name, "JP", tz index]], biggest city first, then "r": [[name, "JP", tz index]], the regions
Names are GeoNames' ASCII names (Hoi An, Zurich). Regions take the time zone of their biggest city.
"""
import json
import sys


def main(src, out):
    def rows(name):
        with open(src + '/' + name, encoding='utf-8') as f:
            for line in f:
                if line.startswith('#') or not line.strip():
                    continue
                yield line.rstrip('\n').split('\t')

    tzs, tzi = [], {}

    def tz(z):
        if z not in tzi:
            tzi[z] = len(tzs)
            tzs.append(z)
        return tzi[z]

    countries = {}
    for r in rows('countryInfo.txt'):
        countries[r[0]] = [r[4], r[10], -1, 0]  # name, currency, tz index, population of the city that set it
    admin1 = {}
    for r in rows('admin1CodesASCII.txt'):
        admin1[r[0]] = {'name': r[2], 'tz': None, 'pop': -1}
    cities = []
    for r in rows('cities15000.txt'):
        cc, a1, pop, zone = r[8], r[10], int(r[14] or 0), r[17]
        if cc not in countries or not zone:
            continue
        cities.append((r[2] or r[1], cc, zone, pop, cc + '.' + a1))
        if pop > countries[cc][3]:
            countries[cc][2], countries[cc][3] = tz(zone), pop
        a = admin1.get(cc + '.' + a1)
        if a and pop > a['pop']:
            a['tz'], a['pop'] = zone, pop
    cities.sort(key=lambda c: -c[3])
    regions, ri = [], {}
    for code, a in sorted(admin1.items()):
        cc = code.split('.')[0]
        if a['tz'] is None or cc not in countries:
            continue
        ri[code] = len(regions)
        regions.append([a['name'], cc, tz(a['tz'])])
    places = [[n, cc, tz(z)] for n, cc, z, p, a1 in cities]
    # the page checks cities first, so a city and a region with one name (Niigata) give the city
    data = {'src': 'Place names: GeoNames (geonames.org), CC BY 4.0', 'tz': tzs,
            'c': {k: v[:3] for k, v in countries.items() if v[2] >= 0}, 'p': places, 'r': regions}
    with open(out, 'w', encoding='utf-8') as f:
        json.dump(data, f, ensure_ascii=False, separators=(',', ':'))
    print('places.json:', len(places), 'cities,', len(regions), 'regions,', len(data['c']), 'countries,', len(tzs), 'time zones')


if __name__ == '__main__':
    main(sys.argv[1], sys.argv[2])
