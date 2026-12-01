"""
Genereert src/model/thermo/nasaData.ts (NASA-7 polynomen uit Cantera nasa_gas.yaml)
en src/model/thermo/steamData.ts (verzadigingstabel IAPWS-IF97 via het pakket `iapws`).

    pip install cantera iapws
    python tools/gen_thermo.py

Niet nodig om de simulator te draaien: de gegenereerde .ts-bestanden staan in de repo.
"""
import os
import cantera as ct
from iapws import IAPWS97

ROOT = os.path.join(os.path.dirname(__file__), '..', 'src', 'model', 'thermo')

# (id, naam in nasa_gas.yaml, omschrijving, aliassen)
SPECIES = [
    # lucht en verbrandingsproducten
    ('O2', 'O2', 'Oxygen', []),
    ('N2', 'N2', 'Nitrogen', []),
    ('Ar', 'Ar', 'Argon', ['AR']),
    ('CO2', 'CO2', 'Carbon dioxide', []),
    ('H2O', 'H2O', 'Water vapour', ['water', 'steam']),
    ('CO', 'CO', 'Carbon monoxide', []),
    ('H2', 'H2', 'Hydrogen', []),
    ('SO2', 'SO2', 'Sulphur dioxide', []),
    ('SO3', 'SO3', 'Sulphur trioxide', []),
    ('HCl', 'HCL', 'Hydrogen chloride', ['HCL']),
    ('Cl2', 'CL2', 'Chlorine', ['CL2']),
    ('HF', 'HF', 'Hydrogen fluoride', []),
    ('HBr', 'HBr', 'Hydrogen bromide', []),
    ('Br2', 'Br2', 'Bromine', []),
    ('NO', 'NO', 'Nitric oxide', []),
    ('NO2', 'NO2', 'Nitrogen dioxide', []),
    ('N2O', 'N2O', 'Nitrous oxide', []),
    # radicalen (alleen voor evenwichten, bv. [O] in Zeldovich)
    ('O', 'O', 'Atomic oxygen', []),
    ('OH', 'OH', 'Hydroxyl', []),
    # koolwaterstoffen
    ('CH4', 'CH4', 'Methane', ['methane']),
    ('C2H6', 'C2H6', 'Ethane', ['ethane']),
    ('C3H8', 'C3H8', 'Propane', ['propane']),
    ('nC4H10', 'C4H10,n-butane', 'n-Butane', ['C4H10', 'n-butane', 'butane']),
    ('iC4H10', 'C4H10,isobutane', 'Isobutane', ['i-butane', 'isobutane']),
    ('nC5H12', 'C5H12,n-pentane', 'n-Pentane', ['C5H12', 'n-pentane', 'pentane']),
    ('iC5H12', 'C5H12,i-pentane', 'Isopentane', ['i-pentane', 'isopentane']),
    ('nC7H16', 'C7H16,n-heptane', 'n-Heptane', ['C7H16', 'n-heptane', 'heptane']),
    ('nC8H18', 'C8H18,n-octane', 'n-Octane', ['C8H18', 'n-octane', 'octane']),
    ('iC8H18', 'C8H18,isooctane', 'Isooctane', ['isooctane']),
    ('C2H4', 'C2H4', 'Ethylene', ['ethylene', 'ethene']),
    ('C3H6', 'C3H6,propylene', 'Propylene', ['propylene', 'propene']),
    ('C2H2', 'C2H2,acetylene', 'Acetylene', ['acetylene']),
    ('1-C4H8', 'C4H8,1-butene', '1-Butene', ['C4H8', '1-butene', 'butene']),
    ('iC4H8', 'C4H8,isobutene', 'Isobutene', ['isobutene', 'isobutylene']),
    ('C4H6', 'C4H6,butadiene', '1,3-Butadiene', ['butadiene']),
    ('1-C6H12', 'C6H12,1-hexene', '1-Hexene', ['C6H12', '1-hexene', 'hexene']),
    ('cC6H12', 'C6H12,cyclo-', 'Cyclohexane', ['cyclohexane']),
    ('C6H6', 'C6H6', 'Benzene', ['benzene']),
    ('C7H8', 'C7H8', 'Toluene', ['toluene']),
    ('C8H10', 'C8H10,ethylbenz', 'Ethylbenzene', ['ethylbenzene']),
    ('C8H8', 'C8H8,styrene', 'Styrene', ['styrene']),
    ('C10H8', 'C10H8,naphthale', 'Naphthalene', ['naphthalene']),
    # zuurstofhoudend
    ('CH3OH', 'CH3OH', 'Methanol', ['methanol', 'CH4O']),
    ('C2H5OH', 'C2H5OH', 'Ethanol', ['ethanol', 'C2H6O']),
    ('1-C3H7OH', 'C3H8O,1propanol', '1-Propanol', ['1-propanol', 'propanol']),
    ('2-C3H7OH', 'C3H8O,2propanol', 'Isopropanol', ['2-propanol', 'isopropanol', 'IPA', 'C3H8O']),
    ('HCHO', 'HCHO,formaldehy', 'Formaldehyde', ['formaldehyde', 'CH2O']),
    ('CH3CHO', 'CH3CHO,ethanal', 'Acetaldehyde', ['acetaldehyde']),
    ('C2H4O', 'C2H4O,ethylen', 'Ethylene oxide', ['ethylene oxide', 'EO']),
    ('C3H6O-PO', 'C3H6O', 'Propylene oxide', ['propylene oxide', 'PO']),
    ('CH3OCH3', 'CH3OCH3', 'Dimethyl ether', ['DME', 'dimethyl ether']),
    ('CH3COOH', 'CH3COOH', 'Acetic acid', ['acetic acid', 'C2H4O2']),
    ('HCOOH', 'HCOOH', 'Formic acid', ['formic acid', 'CH2O2']),
    ('C6H5OH', 'C6H5OH,phenol', 'Phenol', ['phenol', 'C6H6O']),
    # zwavel / stikstof
    ('H2S', 'H2S', 'Hydrogen sulphide', []),
    ('COS', 'COS', 'Carbonyl sulphide', []),
    ('CS2', 'CS2', 'Carbon disulphide', []),
    ('NH3', 'NH3', 'Ammonia', ['ammonia', 'H3N']),
    ('HCN', 'HCN', 'Hydrogen cyanide', ['CHN']),
    ('CH3CN', 'CH3CN', 'Acetonitrile', ['acetonitrile', 'C2H3N']),
    ('N2H4', 'N2H4', 'Hydrazine', ['H4N2']),
    # gechloreerd
    ('CH3Cl', 'CH3CL', 'Methyl chloride', ['CH3CL', 'methyl chloride']),
    ('CH2Cl2', 'CH2CL2', 'Dichloromethane', ['CH2CL2', 'DCM']),
    ('CHCl3', 'CHCL3', 'Chloroform', ['CHCL3', 'chloroform']),
    ('CCl4', 'CCL4', 'Carbon tetrachloride', ['CCL4']),
    ('C2Cl4', 'C2CL4', 'Tetrachloroethylene', ['C2CL4', 'PCE', 'perchloroethylene']),
    ('COCl2', 'COCL2', 'Phosgene', ['COCL2', 'phosgene']),
]


def ts_num(x):
    return repr(float(x)).replace('e+', 'e')


def gen_nasa():
    sp = {s.name: s for s in ct.Species.list_from_file('nasa_gas.yaml')}
    lines = [
        '/* AUTOMATISCH GEGENEREERD door tools/gen_thermo.py – niet met de hand aanpassen. */',
        '/** NASA-7 polynomen (Cantera nasa_gas.yaml, oorspronkelijk McBride/Burcat). Eenheden: cp/R, h/RT, s/R; T in K. */',
        'export interface NasaRec { id: string; name: string; aliases: string[]; atoms: Record<string, number>; mw: number; tmid: number; tmin: number; tmax: number; lo: number[]; hi: number[] }',
        'export const NASA_DATA: NasaRec[] = [',
    ]
    for sid, cname, desc, aliases in SPECIES:
        s = sp[cname]
        t = s.thermo
        c = t.coeffs  # [Tmid, hi(7), lo(7)]
        tmid = c[0]
        hi = [ts_num(v) for v in c[1:8]]
        lo = [ts_num(v) for v in c[8:15]]
        atoms = {k: int(v) for k, v in s.composition.items()}
        gas = ct.Solution(thermo='ideal-gas', species=[s])
        mw = gas.molecular_weights[0]
        lines.append(
            f"  {{ id: '{sid}', name: '{desc}', aliases: {aliases!r}, atoms: {atoms!r}, mw: {mw:.5f}, tmid: {tmid}, tmin: {t.min_temp}, tmax: {t.max_temp},\n"
            f"    lo: [{', '.join(lo)}],\n    hi: [{', '.join(hi)}] }},".replace("'", "'")
        )
    lines.append('];\n')
    with open(os.path.join(ROOT, 'nasaData.ts'), 'w') as f:
        f.write('\n'.join(lines))


def gen_steam():
    rows = []
    T = 10.0
    while T <= 330.0 + 1e-9:
        l = IAPWS97(T=T + 273.15, x=0)
        v = IAPWS97(T=T + 273.15, x=1)
        rows.append((T, l.P * 1e6, l.rho, v.rho, l.h, v.h, l.u, v.u))
        T += 5.0
    lines = [
        '/* AUTOMATISCH GEGENEREERD door tools/gen_thermo.py – niet met de hand aanpassen. */',
        '/** Verzadigd water/stoom (IAPWS-IF97). Kolommen: T [°C], P [Pa abs], ρl, ρv [kg/m³], hl, hv, ul, uv [kJ/kg]. */',
        'export const SAT_TABLE: number[][] = [',
    ]
    for r in rows:
        lines.append('  [' + ', '.join(f'{x:.6g}' for x in r) + '],')
    lines.append('];\n')
    with open(os.path.join(ROOT, 'steamData.ts'), 'w') as f:
        f.write('\n'.join(lines))


if __name__ == '__main__':
    gen_nasa()
    gen_steam()
    print('ok')
