#git clone https://github.com/flaviagiammarino/ablog-sphinx-extension ablog
#python3 -m pip install ./ablog
#chmod -R +w ablog
#rm -r ablog
rm -r docs
make html
cp docs/_static/favicon.ico docs/favicon.ico
git remote set-url origin git@github.com:flaviagiammarino/blog-website.git
git add --all
git commit -m "update blog"
git push origin main