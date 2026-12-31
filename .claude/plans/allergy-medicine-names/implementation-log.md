# Prescription allergy check: every medicine name and its source

Checked 2026-12-31, for `packages/shared/src/domain/medicine-names.ts`. **No dentist has reviewed this list.** It shows
that each name is what the sources say it is; which families must block each other is still a dentist's call.

Sources:
- **FDA number**: the Philippine FDA register of drug products, https://verification.fda.gov.ph (search the brand).
- **WHO code**: the ATC index, https://atcddd.fhi.no/atc_ddd_index/?code=<code>
- **PubChem**: https://pubchem.ncbi.nlm.nih.gov/compound/<CID> (the listed names of the substance).

## Brands

### Amoxicillin

| Name | What is in it | FDA number |
| --- | --- | --- |
| Amoxil | amoxicillin | DRP-6461 |
| Himox | amoxicillin | DR-XY12740 |
| Pediamox | amoxicillin | DR-X8346 |
| Globapen | amoxicillin | DR-XY18414-B |
| Augmentin | co-amoxiclav (amoxicillin + clavulanic acid) | DR-XY34001 |
| Amoclav | co-amoxiclav | DRP-1059 |
| Natravox | co-amoxiclav | DR-XY34778 |

### Paracetamol

| Name | What is in it | FDA number |
| --- | --- | --- |
| Biogesic | paracetamol | DRHR-638 |
| Tempra | paracetamol | DR-4396 |
| Calpol | paracetamol | DR-XY47299 |
| Tylenol | paracetamol | DR-XY47371 |
| Naprex | paracetamol | HRP-462 |
| Aeknil | paracetamol | DR-X576 |
| Alvedon | paracetamol | DRP-10583 |
| Rexidol | paracetamol + caffeine (registered as Rexidol Forte) | DR-XY46238 |
| Saridon | paracetamol + caffeine | DR-XY46456 |
| Neozep | paracetamol mixture | DR-XY29558 |
| Bioflu | paracetamol mixture | DRP-13914 |
| Decolgen | paracetamol mixture | DR-XY41124 |
| Tuseran | paracetamol mixture | DR-XY41123 |
| Sinutab | paracetamol mixture (registered as Sinutab Cold) | DR-XY47296 |
| Nafarin-A | paracetamol mixture | DR-5832 |
| Symdex-D | paracetamol mixture | DR-XY35512 |
| Cortal Flu | paracetamol mixture | DRP 3331 |
| Alaxan | ibuprofen + paracetamol | DR-XY37938 |
| Restolax | ibuprofen + paracetamol | DR-XY24007 |
| Dolcet | tramadol + paracetamol | DR-XY35024 |
| Norgesic | orphenadrine + paracetamol | DRP-8902 |

### Ibuprofen

| Name | What is in it | FDA number |
| --- | --- | --- |
| Advil | ibuprofen | DR-XY29056 |
| Medicol | ibuprofen | DR-XY24958 |
| Midol | ibuprofen | DR-XY30477 |
| Dolan FP | ibuprofen | DRP-13866 |
| Dolan | short for Dolan FP; every Dolan on the register is ibuprofen | DRP-13866 |
| Faspic | ibuprofen | DR-XY32482 |
| Fevral | ibuprofen (registered as New Fevral and Fevral Forte) | DRP-9550 |
| Alaxan | ibuprofen + paracetamol | DR-XY37938 |
| Restolax | ibuprofen + paracetamol | DR-XY24007 |
| Bioflu Non-Drowsy | ibuprofen + phenylephrine | DR-XY45182 |
| Decolgen Sinus | ibuprofen mixture | DR-XY45155 |
| Decolgen Max | ibuprofen mixture | DR-XY47703 |

### Mefenamic acid

| Name | What is in it | FDA number |
| --- | --- | --- |
| Ponstan | mefenamic acid | DRP-2092 |
| Dolfenal | mefenamic acid | DRP-8716 |
| Gardan | mefenamic acid | DRP-7761-01 |
| Ponser | mefenamic acid | DR-XY24412 |
| Analmin | mefenamic acid | DRP-285 |

### Chlorhexidine

| Name | What is in it | FDA number |
| --- | --- | --- |
| Orofresh | chlorhexidine gluconate | DRP-17502 |
| Orowash | chlorhexidine gluconate | DRP-16985 |
| Hyclens | chlorhexidine digluconate | DRHR-1627 |

### Midazolam (never prescribed here)

| Name | What is in it | FDA number |
| --- | --- | --- |
| Dormicum | midazolam | DR-XY28582 |

### Penicillin family, brands

| Name | What is in it | FDA number |
| --- | --- | --- |
| Unasyn | ampicillin + sulbactam, or sultamicillin | DRP-1923 |
| Sumapen | phenoxymethylpenicillin | DR-932 |

### Anti-inflammatory family, brands

| Name | What is in it | FDA number |
| --- | --- | --- |
| Aspilets | aspirin | DR-2350 |
| Cortal | aspirin (registered as Cortal 500) | DR-XY43005 |
| Saridon Max | naproxen | DRP-2227-04 |
| Flanax | naproxen | DR-X7096 |
| Skelan | naproxen | DR-XY27237 |
| Voltaren | diclofenac | DR-X1740 |
| Cataflam | diclofenac | DRP-4018 |
| Toradol | ketorolac | DR-XY14798 |
| Mobic | meloxicam | DR-XY41948 |
| Celebrex | celecoxib | DRP-2052 |
| Arcoxia | etoricoxib | DRP-4079 |

## Brands sold with different ingredients

The app blocks what the named product surely holds and makes a dentist confirm for every other medicine (`MIXED_BRANDS`).

| Name | Always blocks | Why a dentist is asked |
| --- | --- | --- |
| Bioflu | paracetamol | Bioflu Non-Drowsy is ibuprofen (DR-XY45182) |
| Bioflu Non-Drowsy | ibuprofen family | Bioflu is paracetamol (DRP-13914) |
| Decolgen | paracetamol | Decolgen Sinus (DR-XY45155) and Max (DR-XY47703) are ibuprofen |
| Decolgen Sinus, Decolgen Max | ibuprofen family | Decolgen is paracetamol (DR-XY41124) |
| Saridon | paracetamol | Saridon Max is naproxen (DRP-2227-04); Triple Action adds propyphenazone (DR-XY36639) |
| Saridon Max | ibuprofen family | Saridon is paracetamol (DR-XY46456) |
| Cortal | ibuprofen family | Cortal Flu is paracetamol (DRP 3331) |
| Cortal Flu | paracetamol | Cortal 500 is aspirin (DR-XY43005) |
| Neozep | paracetamol | Neozep Cold Tablet, for export, also has salicylamide (DR-XY24987), which WHO lists with aspirin (N02BA05). One Neozep listing has no paracetamol (DRP-9659) |
| Norgesic | paracetamol | In the US it holds aspirin: https://dailymed.nlm.nih.gov/dailymed/drugInfo.cfm?setid=be2761bc-e537-4039-846a-2ffa3d8b2afc |
| Midol | ibuprofen family | In the US it holds paracetamol: https://dailymed.nlm.nih.gov/dailymed/drugInfo.cfm?setid=cabd10f2-a91e-4406-9249-915e306c867b |

## Generic names and spellings

| Name | What it is | Source |
| --- | --- | --- |
| acetaminophen | paracetamol | PubChem CID 1983 |
| amoxycillin | amoxicillin | PubChem CID 33613 |
| co-amoxiclav | amoxicillin + clavulanic acid, "a penicillin antibiotic" | https://www.nhs.uk/medicines/co-amoxiclav/ |
| mefenamic | short for mefenamic acid | WHO M01AG01 |
| chlorhexidine | chlorhexidine | WHO D08AC02 |
| chlorhexidine digluconate | chlorhexidine gluconate | PubChem CID 9552081 |
| codeine | codeine | WHO R05DA04 |
| penicillin | the family | WHO J01C |
| nsaid | the family | https://www.nhs.uk/medicines/nsaids/ |
| non-steroidal anti-inflammatory | the family | https://www.nhs.uk/medicines/nsaids/ |
| aspirin | acetylsalicylic acid | PubChem CID 2244, WHO N02BA01 |

**Penicillin family** (WHO codes): ampicillin (J01CA01), pivampicillin (J01CA02), carbenicillin (J01CA03), bacampicillin (J01CA06), azlocillin (J01CA09), mezlocillin (J01CA10), mecillinam (J01CA11), pivmecillinam (J01CA08), piperacillin (J01CA12), ticarcillin (J01CA13), talampicillin (J01CA15), temocillin (J01CA17), sultamicillin (J01CR04), benzylpenicillin (J01CE01), phenoxymethylpenicillin (J01CE02), pheneticillin (J01CE05), cloxacillin (J01CF02), dicloxacillin (J01CF01), flucloxacillin (J01CF05), oxacillin (J01CF04), meticillin (J01CF03), nafcillin (J01CF06).

**Anti-inflammatory family** (WHO codes): acetylsalicylic acid (N02BA01), naproxen (M01AE02), ketoprofen (M01AE03), dexketoprofen (M01AE17), dexibuprofen (M01AE14), loxoprofen (M01AE19), fenoprofen (M01AE04), flurbiprofen (M01AE09), oxaprozin (M01AE12), tiaprofenic acid (M01AE11), diclofenac (M01AB05), aceclofenac (M01AB16), etodolac (M01AB08), indometacin (M01AB01), sulindac (M01AB02), tolmetin (M01AB03), ketorolac (M01AB15), piroxicam (M01AC01), tenoxicam (M01AC02), lornoxicam (M01AC05), meloxicam (M01AC06), tolfenamic acid (M01AG02), flufenamic acid (M01AG03), meclofenamic acid (M01AG04), phenylbutazone (M01AA01), celecoxib (M01AH01), etoricoxib (M01AH05), parecoxib (M01AH04).

Why a family blocks together: the NHS says ibuprofen may not suit a child who reacted to another anti-inflammatory
medicine (https://www.nhs.uk/medicines/ibuprofen-for-children/), and lists mefenamic acid as one
(https://www.nhs.uk/medicines/nsaids/).

## Removed or left out

- **Orahex**: removed. It is not on the register, and only a shop listing says what is in it. The app now asks a dentist.
- **Bactidol**: never added. The register lists it as hexetidine, not chlorhexidine. The app asks a dentist.
