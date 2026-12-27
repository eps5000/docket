import csv,json
def rows(prefix):
 return [json.loads(line[4:]) for line in open('review-final/'+prefix+'-axes.mjs.txt') if line.startswith('ROW ')]
def cells(r): return [str(x) if x!=None else '' for x in r[1:]]
a,b=rows('base'),rows('review-m12')
old=list(csv.reader(open('review-m12/matrix.csv')))
assert len(a)==len(b)==len(old)-1==2340
with open('review-final/matrix.csv','w') as f:
 w=csv.writer(f,lineterminator='\n')
 w.writerow(old[0][:5]+old[0][-4:]+[x.replace('7b08b05d','d7da4796') for x in old[0][-4:]]+['changed from main','changed from pin'])
 for x,y,z in zip(a,b,old[1:]):
  assert x[0]==y[0]==json.loads(z[0]) and cells(x)==z[1:5]
  if cells(y)!=z[-4:]:print(y,z[-4:])
  w.writerow(z[:5]+z[-4:]+cells(y)+[x!=y,cells(y)!=z[-4:]])
print(sum(x!=y for x,y in zip(a,b)))
